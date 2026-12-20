import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../src/app';
import {
  deployPreview,
  deploySite,
  getSiteEnvVars,
  renameSite,
  setSiteEnvVars,
  validateAndNormalizeEnvVars,
} from '../src/lib/s3';
import { handleSiteProxy, injectRuntimeEnv } from '../src/lib/site-proxy';
import { generateShipDropWorkflow, sealGithubSession } from '../src/lib/github';
import type { RuntimeEnv } from '../src/lib/env';
import type { StorageConfig } from '../src/lib/types';
import { startMockS3, type MockS3Server } from './mock-s3';

const enc = new TextEncoder();
const SECRET = 'env-vars-test-secret-1234567890-abcdef';

let mock: MockS3Server;
let baseConfig: StorageConfig;

function makeEnv(overrides: Partial<RuntimeEnv> = {}): RuntimeEnv {
  return {
    NODE_ENV: 'test',
    SHIPDROP_REQUIRE_AUTH: 'false',
    BETTER_AUTH_SECRET: SECRET,
    GITHUB_OAUTH_SECRET: SECRET,
    SHIPDROP_PUBLIC_BASE_URL: `${mock.endpoint}/shipdrop`,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function deploy(
  slug: string,
  html = '<html><head></head><body>Hello</body></html>',
  env: Record<string, string> = { MODE: 'test' }
) {
  return deploySite(baseConfig, {
    slug,
    files: [{ path: 'index.html', data: enc.encode(html) }],
    env,
  });
}

function api(
  path: string,
  method: string,
  body: unknown,
  env: RuntimeEnv = makeEnv(),
  cookie?: string
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  return createApp().request(
    path,
    { method, headers, body: JSON.stringify(body) },
    env
  );
}

beforeAll(() => {
  mock = startMockS3({ bucket: 'shipdrop', accessKeyId: 'minioadmin' });
  baseConfig = {
    endpoint: mock.endpoint,
    region: 'us-east-1',
    bucket: 'shipdrop',
    accessKeyId: 'minioadmin',
    secretAccessKey: 'minioadmin',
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

describe('validateAndNormalizeEnvVars', () => {
  test('accepts valid keys, trims keys, strips carriage returns and sorts keys', () => {
    const result = validateAndNormalizeEnvVars({
      Z_KEY: 'last\r',
      _A: 123,
      ' B2 ': 'value\r\nline',
      FLAG: true,
    });
    expect(Object.keys(result)).toEqual(['B2', 'FLAG', 'Z_KEY', '_A']);
    expect(result.B2).toBe('value\nline');
    expect(result.Z_KEY).toBe('last');
    expect(result._A).toBe('123');
    expect(result.FLAG).toBe('true');
  });

  test('rejects invalid keys, non-objects and too many variables', () => {
    expect(() => validateAndNormalizeEnvVars(null)).toThrow();
    expect(() => validateAndNormalizeEnvVars([])).toThrow();
    expect(() => validateAndNormalizeEnvVars('nope')).toThrow();
    expect(() => validateAndNormalizeEnvVars({ '1BAD': 'x' })).toThrow(/Invalid environment variable key/);
    expect(() => validateAndNormalizeEnvVars({ 'BAD-KEY': 'x' })).toThrow(/Invalid environment variable key/);
    expect(() => validateAndNormalizeEnvVars({ 'BAD KEY': 'x' })).toThrow(/Invalid environment variable key/);

    const tooMany: Record<string, string> = {};
    for (let i = 0; i < 101; i++) tooMany[`KEY_${i}`] = 'v';
    expect(() => validateAndNormalizeEnvVars(tooMany)).toThrow(/Maximum/);
  });
});

describe('env var REST endpoints', () => {
  test('save, load, update and clear env vars while preserving manifest metadata', async () => {
    const deployed = await deploy('env-site', '<html><head></head><body>v1</body></html>', {
      INITIAL: '1',
    });
    // Link a GitHub repo into the manifest so we can assert preservation.
    const manifestKey = 'sites/env-site/_shipdrop.json';
    const manifest = JSON.parse(new TextDecoder().decode(mock.getObject(manifestKey)!.body));
    manifest.github = {
      owner: 'acme',
      repo: 'site',
      fullName: 'acme/site',
      branch: 'main',
    };
    mock.putObject(manifestKey, JSON.stringify(manifest), 'application/json');

    const put = await api('/api/sites/env-site/env', 'PUT', {
      config: baseConfig,
      envVars: { API_URL: 'https://api.example.com', SECRET_KEY: 's3cr3t' },
    });
    expect(put.status).toBe(200);
    const putData = (await put.json()) as {
      ok: boolean;
      slug: string;
      envVars: Record<string, string>;
      envKeys: string[];
      count: number;
      updatedAt?: string;
    };
    expect(putData.ok).toBe(true);
    expect(putData.envVars).toEqual({
      API_URL: 'https://api.example.com',
      SECRET_KEY: 's3cr3t',
    });
    expect(putData.envKeys).toEqual(['API_URL', 'SECRET_KEY']);
    expect(putData.count).toBe(2);
    expect(putData.updatedAt).toBeTruthy();

    const get = await api('/api/sites/env-site/env/get', 'POST', { config: baseConfig });
    expect(get.status).toBe(200);
    const getData = (await get.json()) as { envVars: Record<string, string>; count: number };
    expect(getData.envVars).toEqual({
      API_URL: 'https://api.example.com',
      SECRET_KEY: 's3cr3t',
    });
    expect(getData.count).toBe(2);

    const loaded = JSON.parse(new TextDecoder().decode(mock.getObject(manifestKey)!.body));
    expect(loaded.versions).toHaveLength(1);
    expect(loaded.activeVersion).toBe(deployed.activeVersion);
    expect(loaded.github.fullName).toBe('acme/site');
    expect(loaded.envVars.API_URL).toBe('https://api.example.com');

    // POST alias updates vars.
    const post = await api('/api/sites/env-site/env', 'POST', {
      config: baseConfig,
      envVars: { API_URL: 'https://v2.example.com' },
    });
    expect(post.status).toBe(200);
    expect(((await post.json()) as { envVars: Record<string, string> }).envVars).toEqual({
      API_URL: 'https://v2.example.com',
    });

    // Clear all vars.
    const clear = await api('/api/sites/env-site/env', 'PUT', {
      config: baseConfig,
      envVars: {},
    });
    expect(clear.status).toBe(200);
    expect(((await clear.json()) as { count: number }).count).toBe(0);

    const getAfter = await getSiteEnvVars(baseConfig, 'env-site');
    expect(getAfter.envVars).toEqual({});
    expect(getAfter.count).toBe(0);
  });

  test('returns 400 on invalid env var keys', async () => {
    await deploy('env-invalid');
    const res = await api('/api/sites/env-invalid/env', 'PUT', {
      config: baseConfig,
      envVars: { 'BAD-KEY': 'value' },
    });
    expect(res.status).toBe(400);
    const data = (await res.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.error).toContain('Invalid environment variable key');
  });

  test('can save env vars for a site before any deploy exists', async () => {
    const res = await setSiteEnvVars(baseConfig, 'fresh-site', { A: '1' });
    expect(res.ok).toBe(true);
    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/fresh-site/_shipdrop.json')!.body)
    );
    expect(manifest.envVars).toEqual({ A: '1' });
    expect(manifest.envKeys).toEqual(['A']);
    expect(manifest.fileCount).toBe(0);
  });
});

describe('env var preservation across deploy and rename', () => {
  test('new versioned deploy keeps saved env vars and merges new ones', async () => {
    await deploy('keep-env', '<html><head></head><body>v1</body></html>', { A: 'one' });
    await setSiteEnvVars(baseConfig, 'keep-env', { A: 'saved', B: 'two' });

    await deploy('keep-env', '<html><head></head><body>v2</body></html>', { C: 'three' });
    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/keep-env/_shipdrop.json')!.body)
    );
    expect(manifest.envVars).toEqual({ A: 'saved', B: 'two', C: 'three' });
    expect(manifest.envKeys).toEqual(['A', 'B', 'C']);
    expect(manifest.versions).toHaveLength(2);
  });

  test('renameSite preserves envVars and envKeys', async () => {
    await deploy('rename-old', '<html><head></head><body>old</body></html>');
    await setSiteEnvVars(baseConfig, 'rename-old', { KEEP: 'yes', OTHER: 'value' });

    await renameSite(baseConfig, 'rename-old', 'rename-new');
    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/rename-new/_shipdrop.json')!.body)
    );
    expect(manifest.envVars).toEqual({ KEEP: 'yes', OTHER: 'value' });
    expect(manifest.envKeys).toEqual(['KEEP', 'OTHER']);
  });
});

describe('site-proxy runtime env injection', () => {
  test('injectRuntimeEnv escapes script-breaking characters and replaces previous injections', () => {
    const html = '<!doctype html><html><head><title>x</title></head><body></body></html>';
    const injected = injectRuntimeEnv(html, {
      DANGEROUS: '</script><script>alert(1)</script>&<>',
    });
    expect(injected).toContain('data-shipdrop-env="1"');
    expect(injected).toContain('window.__SHIPDROP_ENV__=Object.freeze(');
    expect(injected).not.toContain('</script><script>alert(1)');
    expect(injected).toContain('\\u003c/script\\u003e');
    expect(injected).toContain('\\u003e');
    expect(injected).toContain('\\u0026');
    expect(injected.indexOf('data-shipdrop-env')).toBeLessThan(
      injected.indexOf('<title>')
    );

    const replaced = injectRuntimeEnv(injected, { NEXT: '1' });
    expect(replaced.match(/data-shipdrop-env/g)?.length).toBe(1);
    expect(replaced).toContain('"NEXT":"1"');
    expect(replaced).not.toContain('DANGEROUS');

    // No head tag: prepends.
    const prepended = injectRuntimeEnv('<body>hi</body>', { A: '1' });
    expect(prepended.startsWith('<script data-shipdrop-env="1">')).toBe(true);
    // Empty env leaves html unchanged.
    expect(injectRuntimeEnv(html, {})).toBe(html);
  });

  test('injects site env vars into live, versioned and preview HTML', async () => {
    const app = createApp();
    const env = makeEnv();
    await deploy('proxy-env', '<html><head><title>Live</title></head><body>LIVE</body></html>', {
      OLD: '1',
    });
    await deployPreview(baseConfig, {
      slug: 'proxy-env',
      previewId: 'pr-1',
      files: [{ path: 'index.html', data: enc.encode('<html><head></head><body>PREVIEW</body></html>') }],
      env: { PREVIEW_ONLY: '1' },
    });
    await setSiteEnvVars(baseConfig, 'proxy-env', {
      API_URL: 'https://api.example.com',
      XSS: '</script><script>alert(1)</script>',
    });

    for (const path of [
      '/sites/proxy-env/',
      '/sites/proxy-env/versions/v1/',
      '/sites/proxy-env/previews/pr-1/',
    ]) {
      const res = await app.request(path, undefined, env);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('data-shipdrop-env="1"');
      expect(html).toContain('window.__SHIPDROP_ENV__=Object.freeze(');
      expect(html).toContain('https://api.example.com');
      expect(html).not.toContain('</script><script>alert(1)');
      expect(html).toContain('\\u003c/script\\u003e');
    }
  });

  test('blocks requests for _shipdrop.json and _shipdrop.env.json anywhere in path', async () => {
    const app = createApp();
    const env = makeEnv();
    await deploy('secret-site', '<html><head></head><body>ok</body></html>');
    await setSiteEnvVars(baseConfig, 'secret-site', { SECRET: 'hidden' });

    for (const path of [
      '/sites/secret-site/_shipdrop.json',
      '/sites/secret-site/_SHIPDROP.JSON',
      '/sites/secret-site/_shipdrop.env.json',
      '/sites/secret-site/versions/v1/_shipdrop.json',
      '/sites/secret-site/previews/pr-1/_shipdrop.json',
    ]) {
      const res = await app.request(path, undefined, env);
      expect(res.status).toBe(404);
      const body = await res.text();
      expect(body).not.toContain('"envVars"');
      expect(body).not.toContain('hidden');
    }

    const direct = await handleSiteProxy(
      new Request('http://localhost/sites/secret-site/_shipdrop.json'),
      env
    );
    expect(direct.status).toBe(404);
  });
});

describe('GitHub workflow env vars and sync', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('generateShipDropWorkflow emits env block on Build and excludes _shipdrop.json', () => {
    const workflow = generateShipDropWorkflow({
      slug: 'gh-env',
      branch: 'main',
      installCommand: 'npm install',
      buildCommand: 'npm run build',
      outputDir: 'dist',
      enablePreviews: true,
      envVarKeys: ['Z_KEY', 'API_URL', 'invalid-key', 'bad key', 'A_1'],
    });
    const yaml = workflow.yaml;
    expect(yaml).toContain('      - name: Build\n        env:\n          API_URL: ${{ vars.API_URL }}\n          A_1: ${{ vars.A_1 }}\n          Z_KEY: ${{ vars.Z_KEY }}\n        run: "npm run build"');
    expect(yaml).not.toContain('invalid-key');
    expect(yaml).not.toContain('bad key');
    expect(yaml).toContain('--exclude "_shipdrop.json"');
    // No env block when no keys.
    const noKeys = generateShipDropWorkflow({
      slug: 'gh-env',
      branch: 'main',
      installCommand: 'npm install',
      buildCommand: 'npm run build',
      outputDir: 'dist',
      enablePreviews: false,
    });
    expect(noKeys.yaml).not.toContain('        env:\n          A_1');
    expect(noKeys.yaml).toContain('--exclude "_shipdrop.json"');
  });

  async function githubCookie(): Promise<string> {
    const token = await sealGithubSession(SECRET, {
      accessToken: 'gho_env',
      user: { login: 'octocat', name: 'Octo', avatarUrl: '' },
    });
    return `shipdrop_gh_session=${token}`;
  }

  test('sync-env creates and updates Repository Variables on success', async () => {
    const cookie = await githubCookie();
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (method === 'GET' && url.includes('/actions/variables')) {
        return jsonResponse({
          total_count: 1,
          variables: [{ name: 'EXISTING', value: 'old' }],
        });
      }
      if (method === 'POST' || method === 'PATCH') {
        return jsonResponse({ name: (body as { name: string }).name, value: (body as { value: string }).value }, method === 'POST' ? 201 : 204);
      }
      return jsonResponse({ message: 'not found' }, 404);
    }) as typeof fetch;

    const res = await api(
      '/api/github/repos/acme/site/sync-env',
      'POST',
      { envVars: { EXISTING: 'new', NEW_KEY: 'value' } },
      makeEnv(),
      cookie
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      synced: string[];
      created: string[];
      updated: string[];
      envVarKeys: string[];
    };
    expect(data.ok).toBe(true);
    expect(data.created).toEqual(['NEW_KEY']);
    expect(data.updated).toEqual(['EXISTING']);
    expect(data.synced).toEqual(['EXISTING', 'NEW_KEY']);
    expect(data.envVarKeys).toEqual(['EXISTING', 'NEW_KEY']);

    const patch = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/actions/variables/EXISTING'));
    expect(patch?.body).toEqual({ name: 'EXISTING', value: 'new' });
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/actions/variables'));
    expect(post?.body).toEqual({ name: 'NEW_KEY', value: 'value' });
  });

  test('sync-env returns structured needsManualSync on GitHub 403 permission error', async () => {
    const cookie = await githubCookie();
    globalThis.fetch = (async () =>
      jsonResponse({ message: 'Resource not accessible by integration' }, 403)) as unknown as typeof fetch;

    const res = await api(
      '/api/github/repos/acme/site/sync-env',
      'POST',
      { envVars: { API_KEY: 'secret' } },
      makeEnv(),
      cookie
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      needsManualSync: boolean;
      reason: string;
      githubVariablesUrl: string;
      envVarKeys: string[];
      dotenvText: string;
    };
    expect(data.ok).toBe(false);
    expect(data.needsManualSync).toBe(true);
    expect(data.reason).toContain('Resource not accessible by integration');
    expect(data.githubVariablesUrl).toBe(
      'https://github.com/acme/site/settings/variables/actions'
    );
    expect(data.envVarKeys).toEqual(['API_KEY']);
    expect(data.dotenvText).toBe('API_KEY=secret');
  });

  test('sync-env requires a GitHub session', async () => {
    const res = await api(
      '/api/github/repos/acme/site/sync-env',
      'POST',
      { envVars: { A: '1' } },
      makeEnv()
    );
    expect(res.status).toBe(401);
  });

  test('workflow endpoint includes saved env keys when regenerating', async () => {
    await setSiteEnvVars(baseConfig, 'wf-site', { SAVED_KEY: 'x' });
    const cookie = await githubCookie();
    let yamlSent = '';
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PUT' && url.includes('/contents/.github/workflows/shipdrop.yml')) {
        const body = JSON.parse(String(init.body)) as { content: string };
        yamlSent = Buffer.from(body.content, 'base64').toString('utf8');
        return jsonResponse({ content: { sha: 'sha-1' } }, 201);
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;

    const res = await api(
      '/api/github/repos/acme/site/workflow',
      'POST',
      {
        slug: 'wf-site',
        branch: 'main',
        buildCommand: 'npm run build',
        config: baseConfig,
      },
      makeEnv(),
      cookie
    );
    expect(res.status).toBe(200);
    expect(yamlSent).toContain('SAVED_KEY: ${{ vars.SAVED_KEY }}');
  });
});
