import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../src/app';
import { renameSite, SiteConflictError, SiteNotFoundError } from '../src/lib/s3';
import { resetAlertCooldown, setEmailSender, type EmailMessage } from '../src/lib/email';
import type { RuntimeEnv } from '../src/lib/env';
import type { StorageConfig } from '../src/lib/types';
import { startMockS3, type MockS3Server } from './mock-s3';

let mock: MockS3Server;
let baseConfig: StorageConfig;
let sent: EmailMessage[];

const SECRET = 'test-secret-for-shipdrop-rename-at-least-32-chars-123456';
const enc = new TextEncoder();

function makeEnv(overrides: Record<string, string | undefined> = {}): RuntimeEnv {
  return {
    NODE_ENV: 'test',
    SHIPDROP_REQUIRE_AUTH: 'true',
    BETTER_AUTH_SECRET: SECRET,
    BETTER_AUTH_URL: 'http://localhost',
    RESEND_API_KEY: 're_test_key',
    RESEND_FROM_EMAIL: 'ShipDrop <shipdrop@example.com>',
    ALLOWED_EMAILS: '',
    ...overrides,
  };
}

function setCookiesFrom(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0];
}

function sessionCookieHeader(res: Response): string {
  return setCookiesFrom(res)
    .filter((c) => c.startsWith('better-auth.') || c.startsWith('__Secure-better-auth.'))
    .map(cookiePair)
    .join('; ');
}

function extractOtp(message: EmailMessage): string {
  const match = /\b(\d{6})\b/.exec(message.text) || /\b(\d{6})\b/.exec(message.html);
  if (!match) throw new Error('OTP not found in email');
  return match[1];
}

async function signIn(app: ReturnType<typeof createApp>, env: RuntimeEnv, email: string): Promise<string> {
  const sendRes = await app.request(
    '/api/auth/email-otp/send-verification-otp',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost' },
      body: JSON.stringify({ email, type: 'sign-in' }),
    },
    env
  );
  expect(sendRes.status).toBe(200);
  const challenge = setCookiesFrom(sendRes).find((c) => c.startsWith('shipdrop_otp_challenge='));
  const otpMessage = [...sent].reverse().find((m) => m.to === email.toLowerCase());
  if (!otpMessage) throw new Error('OTP email not found');
  const otp = extractOtp(otpMessage);
  const signInRes = await app.request(
    '/api/auth/sign-in/email-otp',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost',
        cookie: challenge ? cookiePair(challenge) : '',
      },
      body: JSON.stringify({ email, otp }),
    },
    env
  );
  expect(signInRes.status).toBe(200);
  return sessionCookieHeader(signInRes);
}

async function deploy(
  app: ReturnType<typeof createApp>,
  slug: string,
  files: Array<{ path: string; data: string; type?: string }> = [
    { path: 'index.html', data: '<html><head></head><body>Hello</body></html>', type: 'text/html' },
  ]
): Promise<void> {
  const form = new FormData();
  form.append('config', JSON.stringify(baseConfig));
  form.append('slug', slug);
  form.append('env', JSON.stringify({ MODE: 'test' }));
  form.append('paths', JSON.stringify(files.map((f) => f.path)));
  for (const file of files) {
    form.append(
      'files',
      new File([enc.encode(file.data)], file.path.split('/').pop() || 'file', {
        type: file.type ?? 'application/octet-stream',
      }),
      file.path.split('/').pop() || 'file'
    );
  }
  const res = await app.request('/api/deploy', { method: 'POST', body: form });
  expect(res.status).toBe(200);
}

function apiRequest(
  path: string,
  method: 'PATCH' | 'POST',
  body: unknown,
  env?: RuntimeEnv,
  cookie?: string
): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    origin: 'http://localhost',
  };
  if (cookie) headers.cookie = cookie;
  return Promise.resolve(
    appRequest(path, method, body, env, headers)
  );
}

async function appRequest(
  path: string,
  method: string,
  body: unknown,
  env: RuntimeEnv | undefined,
  headers: Record<string, string>
): Promise<Response> {
  const app = createApp();
  return app.request(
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
    publicBaseUrl: 'https://cdn.example.com',
  };
});

afterAll(() => {
  mock.stop();
});

beforeEach(() => {
  sent = [];
  resetAlertCooldown();
  setEmailSender(async (message) => {
    sent.push(message);
    return { data: { id: `mock-${sent.length}` }, error: null };
  });
  for (const key of mock.listKeys()) mock.objects.delete(key);
});

afterEach(() => {
  setEmailSender(null);
  resetAlertCooldown();
});

describe('renameSite', () => {
  test('copies every object, updates the manifest and deletes the old prefix', async () => {
    mock.putObject('sites/alpha/index.html', '<html><head></head><body>Alpha</body></html>', 'text/html; charset=utf-8');
    mock.putObject('sites/alpha/assets/app.js', 'console.log(1)', 'text/javascript; charset=utf-8');
    mock.objects.get('sites/alpha/assets/app.js')!.cacheControl =
      'public, max-age=31536000, immutable';
    mock.putObject(
      'sites/alpha/_shipdrop.json',
      JSON.stringify({
        slug: 'alpha',
        createdAt: '2026-01-01T00:00:00.000Z',
        fileCount: 3,
        envKeys: ['A'],
        totalBytes: 42,
        publicUrl: 'https://cdn.example.com/sites/alpha/index.html',
        spa: true,
      }),
      'application/json; charset=utf-8'
    );

    const result = await renameSite(baseConfig, 'alpha', 'beta');
    expect(result.ok).toBe(true);
    expect(result.oldSlug).toBe('alpha');
    expect(result.slug).toBe('beta');
    expect(result.publicUrl).toBe('https://cdn.example.com/sites/beta/index.html');
    expect(result.movedCount).toBe(3);
    expect(Number.isNaN(Date.parse(result.updatedAt))).toBe(false);

    expect(mock.listKeys().filter((k) => k.startsWith('sites/alpha/'))).toEqual([]);
    expect(mock.listKeys().filter((k) => k.startsWith('sites/beta/'))).toEqual([
      'sites/beta/_shipdrop.json',
      'sites/beta/assets/app.js',
      'sites/beta/index.html',
    ]);

    const copiedJs = mock.getObject('sites/beta/assets/app.js')!;
    expect(new TextDecoder().decode(copiedJs.body)).toBe('console.log(1)');
    expect(copiedJs.contentType).toContain('text/javascript');
    expect(copiedJs.cacheControl).toBe('public, max-age=31536000, immutable');

    const copiedHtml = mock.getObject('sites/beta/index.html')!;
    expect(copiedHtml.contentType).toContain('text/html');

    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/beta/_shipdrop.json')!.body)
    );
    expect(manifest.slug).toBe('beta');
    expect(manifest.publicUrl).toBe('https://cdn.example.com/sites/beta/index.html');
    expect(manifest.updatedAt).toBe(result.updatedAt);
    expect(manifest.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(manifest.fileCount).toBe(3);
    expect(manifest.envKeys).toEqual(['A']);
    expect(manifest.totalBytes).toBe(42);
    expect(manifest.spa).toBe(true);
  });

  test('throws SiteNotFoundError when the source prefix has no objects', async () => {
    await expect(renameSite(baseConfig, 'missing', 'fresh')).rejects.toBeInstanceOf(
      SiteNotFoundError
    );
  });

  test('throws SiteConflictError without clobbering when the target exists', async () => {
    mock.putObject('sites/alpha/index.html', '<html>alpha</html>', 'text/html');
    mock.putObject('sites/beta/index.html', '<html>beta</html>', 'text/html');
    await expect(renameSite(baseConfig, 'alpha', 'beta')).rejects.toBeInstanceOf(
      SiteConflictError
    );
    expect(mock.listKeys()).toEqual(['sites/alpha/index.html', 'sites/beta/index.html']);
    expect(new TextDecoder().decode(mock.getObject('sites/beta/index.html')!.body)).toBe(
      '<html>beta</html>'
    );
  });
});

describe('PATCH /api/sites/:slug and POST /api/sites/:slug/rename', () => {
  test('renames via PATCH, accepts the storage alias and updates the sites list', async () => {
    const app = createApp();
    await deploy(app, 'old-site');
    const res = await app.request('/api/sites/old-site', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ storage: baseConfig, newSlug: 'new-site' }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      oldSlug: string;
      slug: string;
      publicUrl: string;
      movedCount: number;
      updatedAt: string;
    };
    expect(data.ok).toBe(true);
    expect(data.oldSlug).toBe('old-site');
    expect(data.slug).toBe('new-site');
    expect(data.publicUrl).toBe('https://cdn.example.com/sites/new-site/index.html');
    expect(data.movedCount).toBe(5);
    expect(Number.isNaN(Date.parse(data.updatedAt))).toBe(false);
    expect(mock.listKeys().some((k) => k.startsWith('sites/old-site/'))).toBe(false);

    const listRes = await app.request('/api/sites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig }),
    });
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { sites: Array<{ slug: string }> };
    expect(listData.sites.map((s) => s.slug)).toContain('new-site');
    expect(listData.sites.map((s) => s.slug)).not.toContain('old-site');
  });

  test('renames via POST /api/sites/:slug/rename', async () => {
    const app = createApp();
    await deploy(app, 'post-old');
    const res = await app.request('/api/sites/post-old/rename', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig, newSlug: 'post-new' }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { slug: string };
    expect(data.slug).toBe('post-new');
  });

  test('returns 400 for invalid or unchanged new slug', async () => {
    const app = createApp();
    await deploy(app, 'valid-slug');

    for (const newSlug of ['Bad_Slug', '', 'UPPER', 'has space', 'valid-slug']) {
      const res = await app.request('/api/sites/valid-slug', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: baseConfig, newSlug }),
      });
      expect(res.status).toBe(400);
    }

    const same = await app.request('/api/sites/valid-slug', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig, newSlug: 'valid-slug' }),
    });
    expect(same.status).toBe(400);
    const sameData = (await same.json()) as { error: string };
    expect(sameData.error).toContain('different');
  });

  test('returns 404 when the source site does not exist', async () => {
    const res = await apiRequest(
      '/api/sites/no-such/rename',
      'POST',
      { config: baseConfig, newSlug: 'target' }
    );
    expect(res.status).toBe(404);
    const data = (await res.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.error.length).toBeGreaterThan(0);
  });

  test('returns 409 when the target slug already exists', async () => {
    const app = createApp();
    await deploy(app, 'source');
    await deploy(app, 'taken');
    const res = await app.request('/api/sites/source', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig, newSlug: 'taken' }),
    });
    expect(res.status).toBe(409);
    const data = (await res.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.error).toBe('A site with slug "taken" already exists');
  });

  test('returns 401 unauthenticated in production auth mode', async () => {
    const app = createApp();
    const env = makeEnv();
    const patch = await app.request(
      '/api/sites/foo',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ config: baseConfig, newSlug: 'bar' }),
      },
      env
    );
    expect(patch.status).toBe(401);
    expect(((await patch.json()) as { code: string }).code).toBe('UNAUTHORIZED');

    const post = await app.request(
      '/api/sites/foo/rename',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ config: baseConfig, newSlug: 'bar' }),
      },
      env
    );
    expect(post.status).toBe(401);
  });

  test('sends a rename notification email when authenticated and keeps failures non-fatal', async () => {
    const app = createApp();
    const env = makeEnv();
    await deploy(app, 'mail-old');
    const cookie = await signIn(app, env, 'actor@example.com');
    sent = [];

    const res = await app.request(
      '/api/sites/mail-old',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost',
          cookie,
        },
        body: JSON.stringify({ config: baseConfig, newSlug: 'mail-new' }),
      },
      env
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      emailNotification?: { sent: boolean; warning?: string };
    };
    expect(data.emailNotification?.sent).toBe(true);
    expect(sent.length).toBe(1);
    expect(sent[0].to).toBe('actor@example.com');
    expect(sent[0].subject).toContain('mail-old');
    expect(sent[0].subject).toContain('mail-new');
    expect(sent[0].text).toContain('mail-new');

    // Failure from Resend must not fail the rename.
    setEmailSender(async () => ({ data: null, error: { message: 'mail service down' } }));
    const failed = await app.request(
      '/api/sites/mail-new/rename',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost',
          cookie,
        },
        body: JSON.stringify({ config: baseConfig, newSlug: 'mail-third' }),
      },
      env
    );
    expect(failed.status).toBe(200);
    const failedData = (await failed.json()) as {
      slug: string;
      emailNotification?: { sent: boolean; warning?: string };
    };
    expect(failedData.slug).toBe('mail-third');
    expect(failedData.emailNotification?.sent).toBe(false);
    expect(failedData.emailNotification?.warning).toContain('mail service down');

    // A thrown sender error must also be non-fatal.
    setEmailSender(async () => {
      throw new Error('network exploded');
    });
    const thrown = await app.request(
      '/api/sites/mail-third',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost',
          cookie,
        },
        body: JSON.stringify({ config: baseConfig, newSlug: 'mail-fourth' }),
      },
      env
    );
    expect(thrown.status).toBe(200);
    const thrownData = (await thrown.json()) as {
      emailNotification?: { sent: boolean; warning?: string };
    };
    expect(thrownData.emailNotification?.sent).toBe(false);
    expect(thrownData.emailNotification?.warning).toContain('network exploded');
  });
});
