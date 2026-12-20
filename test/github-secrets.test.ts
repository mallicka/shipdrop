import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import nacl from 'tweetnacl';
import { blake2b } from 'blakejs';
import { createApp } from '../src/app';
import {
  buildStorageSecretsMap,
  sealGithubSession,
  syncRepoSecrets,
  type FetchLike,
} from '../src/lib/github';
import {
  encryptGitHubSecret,
  openSealedBox,
  sealBox,
} from '../src/lib/sealed-box';
import type { RuntimeEnv } from '../src/lib/env';
import type { StorageConfig } from '../src/lib/types';
import { startMockS3, type MockS3Server } from './mock-s3';

const SECRET = 'github-secrets-test-secret-1234567890-abcdef';

let mock: MockS3Server;
let baseConfig: StorageConfig;
const recipient = nacl.box.keyPair();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const recipientPublicKeyBase64 = bytesToBase64(recipient.publicKey);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeEnv(): RuntimeEnv {
  return {
    NODE_ENV: 'test',
    SHIPDROP_REQUIRE_AUTH: 'false',
    BETTER_AUTH_SECRET: SECRET,
    GITHUB_OAUTH_SECRET: SECRET,
  };
}

async function githubCookie(): Promise<string> {
  const token = await sealGithubSession(SECRET, {
    accessToken: 'gho_secrets',
    user: { login: 'octocat', name: 'Octo', avatarUrl: '' },
  });
  return `shipdrop_gh_session=${token}`;
}

beforeAll(() => {
  mock = startMockS3({ bucket: 'shipdrop', accessKeyId: 'AKIA_TEST_ID' });
  baseConfig = {
    endpoint: mock.endpoint,
    region: 'auto',
    bucket: 'shipdrop',
    accessKeyId: 'AKIA_TEST_ID',
    secretAccessKey: 'super-secret-key-value',
    forcePathStyle: true,
    publicBaseUrl: `${mock.endpoint}/shipdrop`,
  };
});

afterAll(() => {
  mock.stop();
});

beforeEach(() => {
  for (const key of mock.listKeys()) mock.objects.delete(key);
});

describe('sealed-box encryption', () => {
  test('sealBox matches libsodium crypto_box_seal and openSealedBox round-trips', () => {
    const plaintext = new TextEncoder().encode('hello ✓ secret');
    const sealed = sealBox(plaintext, recipient.publicKey);
    expect(sealed.length).toBe(32 + plaintext.length + 16);

    const ephemeralPublicKey = sealed.slice(0, 32);
    const boxed = sealed.slice(32);
    const concat = new Uint8Array(64);
    concat.set(ephemeralPublicKey, 0);
    concat.set(recipient.publicKey, 32);
    const nonce = blake2b(concat, undefined, 24);
    expect(nonce.length).toBe(24);

    const opened = nacl.box.open(
      boxed,
      nonce,
      ephemeralPublicKey,
      recipient.secretKey
    );
    expect(opened).not.toBeNull();
    expect(Array.from(opened!)).toEqual(Array.from(plaintext));

    const viaHelper = openSealedBox(
      sealed,
      recipient.publicKey,
      recipient.secretKey
    );
    expect(viaHelper).not.toBeNull();
    expect(new TextDecoder().decode(viaHelper!)).toBe('hello ✓ secret');

    expect(
      openSealedBox(sealed.slice(0, 40), recipient.publicKey, recipient.secretKey)
    ).toBeNull();
    expect(
      openSealedBox(sealed, nacl.box.keyPair().publicKey, recipient.secretKey)
    ).toBeNull();
  });

  test('encryptGitHubSecret encrypts UTF-8 text to a decryptable base64 sealed box', () => {
    const encrypted = encryptGitHubSecret('s3cr3t-value', recipientPublicKeyBase64);
    const bytes = base64ToBytes(encrypted);
    expect(bytes.length).toBe(32 + new TextEncoder().encode('s3cr3t-value').length + 16);
    const opened = openSealedBox(bytes, recipient.publicKey, recipient.secretKey);
    expect(new TextDecoder().decode(opened!)).toBe('s3cr3t-value');
    expect(() => encryptGitHubSecret('x', 'not-a-key')).toThrow();
  });
});

describe('buildStorageSecretsMap', () => {
  test('returns the exact 5 ShipDrop S3/R2 secret names', () => {
    const map = buildStorageSecretsMap(baseConfig);
    expect(Object.keys(map)).toEqual([
      'SHIPDROP_S3_ENDPOINT',
      'SHIPDROP_S3_BUCKET',
      'SHIPDROP_S3_REGION',
      'SHIPDROP_S3_ACCESS_KEY_ID',
      'SHIPDROP_S3_SECRET_ACCESS_KEY',
    ]);
    expect(map.SHIPDROP_S3_ENDPOINT).toBe(mock.endpoint);
    expect(map.SHIPDROP_S3_BUCKET).toBe('shipdrop');
    expect(map.SHIPDROP_S3_REGION).toBe('auto');
    expect(map.SHIPDROP_S3_ACCESS_KEY_ID).toBe('AKIA_TEST_ID');
    expect(map.SHIPDROP_S3_SECRET_ACCESS_KEY).toBe('super-secret-key-value');

    const noEndpoint = buildStorageSecretsMap({
      region: '',
      bucket: '',
      accessKeyId: '',
      secretAccessKey: '',
    });
    expect(noEndpoint.SHIPDROP_S3_ENDPOINT).toBe(
      'https://s3.us-east-1.amazonaws.com'
    );
    expect(noEndpoint.SHIPDROP_S3_REGION).toBe('auto');
    expect(noEndpoint.SHIPDROP_S3_BUCKET).toBeUndefined();
  });
});

describe('syncRepoSecrets', () => {
  test('happy path encrypts each secret with the repo public key and PUTs it', async () => {
    const map = buildStorageSecretsMap(baseConfig);
    const puts: Array<{ url: string; body: { encrypted_value: string; key_id: string } }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/actions/secrets/public-key')) {
        return jsonResponse({ key_id: 'key-123', key: recipientPublicKeyBase64 });
      }
      if (init?.method === 'PUT' && url.includes('/actions/secrets/')) {
        puts.push({
          url,
          body: JSON.parse(String(init.body)) as {
            encrypted_value: string;
            key_id: string;
          },
        });
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ message: 'not found' }, 404);
    };

    const result = await syncRepoSecrets('tok', 'acme', 'site', map, fetchImpl);
    expect(result.ok).toBe(true);
    expect(result.synced).toEqual(Object.keys(map));
    expect(result.failed).toEqual([]);
    expect(result.needsManualSecrets).toBe(false);
    expect(result.requiredSecretNames).toEqual(Object.keys(map));
    expect(result.githubSecretsUrl).toBe(
      'https://github.com/acme/site/settings/secrets/actions'
    );
    expect(puts).toHaveLength(5);

    for (const put of puts) {
      const name = decodeURIComponent(put.url.split('/actions/secrets/')[1]);
      expect(put.body.key_id).toBe('key-123');
      const bytes = base64ToBytes(put.body.encrypted_value);
      const opened = openSealedBox(bytes, recipient.publicKey, recipient.secretKey);
      expect(opened).not.toBeNull();
      expect(new TextDecoder().decode(opened!)).toBe(map[name]);
    }
  });

  test('returns structured needsManualSecrets fallback on 403 without throwing', async () => {
    const map = buildStorageSecretsMap(baseConfig);
    const fetchImpl: FetchLike = async () =>
      jsonResponse({ message: 'Resource not accessible by integration' }, 403);

    const result = await syncRepoSecrets('tok', 'acme', 'site', map, fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.needsManualSecrets).toBe(true);
    expect(result.synced).toEqual([]);
    expect(result.reason).toContain('Resource not accessible by integration');
    expect(result.githubSecretsUrl).toBe(
      'https://github.com/acme/site/settings/secrets/actions'
    );
    expect(result.requiredSecretNames).toEqual(Object.keys(map));
  });
});

describe('GitHub secrets endpoints', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function installFetchMock(options: {
    publicKeyForbidden?: boolean;
    secretPutForbidden?: boolean;
    workflowForbidden?: boolean;
  } = {}) {
    const secretPuts: Array<{ url: string; body: { encrypted_value: string; key_id: string } }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && url.includes('/actions/secrets/public-key')) {
        if (options.publicKeyForbidden) {
          return jsonResponse({ message: 'Resource not accessible by integration' }, 403);
        }
        return jsonResponse({ key_id: 'key-123', key: recipientPublicKeyBase64 });
      }
      if (method === 'PUT' && url.includes('/actions/secrets/')) {
        if (options.secretPutForbidden) {
          return jsonResponse({ message: 'Resource not accessible by integration' }, 403);
        }
        secretPuts.push({
          url,
          body: JSON.parse(String(init?.body)) as {
            encrypted_value: string;
            key_id: string;
          },
        });
        return new Response(null, { status: 204 });
      }
      if (method === 'PUT' && url.includes('/contents/.github/workflows/shipdrop.yml')) {
        if (options.workflowForbidden) {
          return jsonResponse({ message: 'Resource not accessible by integration' }, 403);
        }
        return jsonResponse({ content: { sha: 'workflow-sha' } }, 201);
      }
      if (method === 'GET' && url.includes('/contents/.github/workflows/shipdrop.yml')) {
        return jsonResponse({ message: 'Not Found' }, 404);
      }
      if (url.includes('/actions/workflows/shipdrop.yml/dispatches')) {
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ message: 'not found' }, 404);
    }) as typeof fetch;
    return secretPuts;
  }

  test('POST /api/github/import includes secretsResult on success and never returns secret values', async () => {
    const cookie = await githubCookie();
    const secretPuts = installFetchMock();
    const res = await createApp().request(
      '/api/github/import',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          config: baseConfig,
          owner: 'acme',
          repo: 'site',
          slug: 'secret-import',
          branch: 'main',
          buildCommand: 'npm run build',
        }),
      },
      makeEnv()
    );
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain('super-secret-key-value');
    expect(secretPuts).toHaveLength(5);
    const data = JSON.parse(raw) as {
      ok: boolean;
      secretsResult?: {
        ok: boolean;
        synced: string[];
        failed: unknown[];
        githubSecretsUrl: string;
      };
    };
    expect(data.ok).toBe(true);
    expect(data.secretsResult?.ok).toBe(true);
    expect(data.secretsResult?.synced).toHaveLength(5);
    expect(data.secretsResult?.synced).toContain('SHIPDROP_S3_SECRET_ACCESS_KEY');
    expect(data.secretsResult?.failed).toEqual([]);
  });

  test('POST /api/github/import includes manual secretsResult and manual workflow fallback on 403', async () => {
    const cookie = await githubCookie();
    installFetchMock({ publicKeyForbidden: true, workflowForbidden: true });
    const res = await createApp().request(
      '/api/github/import',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          config: baseConfig,
          owner: 'acme',
          repo: 'site',
          slug: 'secret-manual',
          branch: 'main',
        }),
      },
      makeEnv()
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      needsManualWorkflow?: boolean;
      secretsResult?: {
        ok: boolean;
        needsManualSecrets?: boolean;
        githubSecretsUrl: string;
        requiredSecretNames: string[];
      };
    };
    expect(data.ok).toBe(true);
    expect(data.needsManualWorkflow).toBe(true);
    expect(data.secretsResult?.ok).toBe(false);
    expect(data.secretsResult?.needsManualSecrets).toBe(true);
    expect(data.secretsResult?.githubSecretsUrl).toBe(
      'https://github.com/acme/site/settings/secrets/actions'
    );
    expect(data.secretsResult?.requiredSecretNames).toHaveLength(5);
  });

  test('POST /api/github/repos/:owner/:repo/workflow syncs secrets on commit and on manual fallback', async () => {
    const cookie = await githubCookie();
    installFetchMock();
    const commitRes = await createApp().request(
      '/api/github/repos/acme/site/workflow',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          slug: 'wf-secrets',
          branch: 'main',
          buildCommand: 'npm run build',
          config: baseConfig,
        }),
      },
      makeEnv()
    );
    expect(commitRes.status).toBe(200);
    const commitData = (await commitRes.json()) as {
      ok: boolean;
      sha: string;
      secretsResult?: { ok: boolean; synced: string[] };
    };
    expect(commitData.ok).toBe(true);
    expect(commitData.secretsResult?.ok).toBe(true);
    expect(commitData.secretsResult?.synced).toHaveLength(5);

    installFetchMock({ publicKeyForbidden: true, workflowForbidden: true });
    const manualRes = await createApp().request(
      '/api/github/repos/acme/site/workflow',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          slug: 'wf-manual',
          branch: 'main',
          config: baseConfig,
        }),
      },
      makeEnv()
    );
    expect(manualRes.status).toBe(403);
    const manualData = (await manualRes.json()) as {
      needsManualWorkflow?: boolean;
      secretsResult?: { needsManualSecrets?: boolean; githubSecretsUrl: string };
    };
    expect(manualData.needsManualWorkflow).toBe(true);
    expect(manualData.secretsResult?.needsManualSecrets).toBe(true);
    expect(manualData.secretsResult?.githubSecretsUrl).toBe(
      'https://github.com/acme/site/settings/secrets/actions'
    );
  });

  test('POST /api/github/repos/:owner/:repo/sync-secrets returns secretsResult on success and 403 fallback', async () => {
    const cookie = await githubCookie();
    installFetchMock();
    const okRes = await createApp().request(
      '/api/github/repos/acme/site/sync-secrets',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ config: baseConfig }),
      },
      makeEnv()
    );
    expect(okRes.status).toBe(200);
    const raw = await okRes.text();
    expect(raw).not.toContain('super-secret-key-value');
    const okData = JSON.parse(raw) as {
      secretsResult?: { ok: boolean; synced: string[]; failed: unknown[] };
    };
    expect(okData.secretsResult?.ok).toBe(true);
    expect(okData.secretsResult?.synced).toHaveLength(5);
    expect(okData.secretsResult?.failed).toEqual([]);

    installFetchMock({ publicKeyForbidden: true });
    const manualRes = await createApp().request(
      '/api/github/repos/acme/site/sync-secrets',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ config: baseConfig }),
      },
      makeEnv()
    );
    expect(manualRes.status).toBe(200);
    const manualData = (await manualRes.json()) as {
      secretsResult?: {
        ok: boolean;
        needsManualSecrets?: boolean;
        githubSecretsUrl: string;
        requiredSecretNames: string[];
      };
    };
    expect(manualData.secretsResult?.ok).toBe(false);
    expect(manualData.secretsResult?.needsManualSecrets).toBe(true);
    expect(manualData.secretsResult?.githubSecretsUrl).toBe(
      'https://github.com/acme/site/settings/secrets/actions'
    );
    expect(manualData.secretsResult?.requiredSecretNames).toHaveLength(5);

    const unauth = await createApp().request(
      '/api/github/repos/acme/site/sync-secrets',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: baseConfig }),
      },
      makeEnv()
    );
    expect(unauth.status).toBe(401);
  });
});
