import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../src/app';
import { resetAlertCooldown, setEmailSender, type EmailMessage } from '../src/lib/email';
import type { RuntimeEnv } from '../src/lib/env';
import type { StorageConfig } from '../src/lib/types';
import { startMockS3, type MockS3Server } from './mock-s3';

let mock: MockS3Server;
let baseConfig: StorageConfig;
let sent: EmailMessage[];

const SECRET = 'test-secret-for-shipdrop-auth-at-least-32-chars-123456';
const enc = new TextEncoder();

function makeEnv(overrides: Record<string, string | undefined> = {}): RuntimeEnv {
  return {
    NODE_ENV: 'test',
    SHIPDROP_REQUIRE_AUTH: 'true',
    BETTER_AUTH_SECRET: SECRET,
    BETTER_AUTH_URL: 'http://localhost',
    RESEND_API_KEY: 're_test_key',
    RESEND_FROM_EMAIL: 'ShipDrop <shipdrop@cliniqx.ai>',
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

function findCookie(res: Response, name: string): string | undefined {
  return setCookiesFrom(res).find((c) => c.startsWith(`${name}=`));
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

async function jsonPost(
  app: ReturnType<typeof createApp>,
  path: string,
  body: unknown,
  env: RuntimeEnv,
  cookie?: string
): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    origin: 'http://localhost',
  };
  if (cookie) headers.cookie = cookie;
  return app.request(
    path,
    { method: 'POST', headers, body: JSON.stringify(body) },
    env
  );
}

async function deployRequest(
  app: ReturnType<typeof createApp>,
  env: RuntimeEnv,
  slug: string,
  cookie?: string
): Promise<Response> {
  const form = new FormData();
  form.append('config', JSON.stringify(baseConfig));
  form.append('slug', slug);
  form.append('env', JSON.stringify({ MODE: 'test' }));
  form.append('paths', JSON.stringify(['index.html']));
  form.append(
    'files',
    new File([enc.encode('<html><head></head><body>Auth</body></html>')], 'index.html', {
      type: 'text/html',
    }),
    'index.html'
  );
  const headers: Record<string, string> = { origin: 'http://localhost' };
  if (cookie) headers.cookie = cookie;
  return app.request('/api/deploy', { method: 'POST', body: form, headers }, env);
}

async function sendOtp(
  app: ReturnType<typeof createApp>,
  env: RuntimeEnv,
  email: string
): Promise<{ res: Response; otp?: string; challengeCookie?: string }> {
  const before = sent.length;
  const res = await jsonPost(
    app,
    '/api/auth/email-otp/send-verification-otp',
    { email, type: 'sign-in' },
    env
  );
  const challenge = findCookie(res, 'shipdrop_otp_challenge');
  const newMessages = sent.slice(before);
  const otpMessage = newMessages.find((m) => m.to === email.toLowerCase());
  return {
    res,
    otp: otpMessage ? extractOtp(otpMessage) : undefined,
    challengeCookie: challenge ? cookiePair(challenge) : undefined,
  };
}

async function signInWithOtp(
  app: ReturnType<typeof createApp>,
  env: RuntimeEnv,
  email: string,
  otp: string,
  challengeCookie: string
): Promise<Response> {
  return jsonPost(
    app,
    '/api/auth/sign-in/email-otp',
    { email, otp },
    env,
    challengeCookie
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
    publicBaseUrl: 'http://localhost:9000/shipdrop',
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
});

afterEach(() => {
  setEmailSender(null);
  resetAlertCooldown();
});

describe('production auth gate — unauthenticated requests', () => {
  test('returns 401 on every protected CRUD route', async () => {
    const app = createApp();
    const env = makeEnv();

    const status = await app.request('/api/auth/status', undefined, env);
    expect(status.status).toBe(200);
    const statusData = (await status.json()) as {
      ok: boolean;
      authRequired: boolean;
      configValid: boolean;
      mode: string;
      authenticated: boolean;
    };
    expect(statusData.ok).toBe(true);
    expect(statusData.authRequired).toBe(true);
    expect(statusData.configValid).toBe(true);
    expect(statusData.mode).toBe('open');
    expect(statusData.authenticated).toBe(false);

    const testConnection = await jsonPost(app, '/api/test-connection', { config: baseConfig }, env);
    expect(testConnection.status).toBe(401);
    expect(((await testConnection.json()) as { code: string }).code).toBe('UNAUTHORIZED');

    const sites = await jsonPost(app, '/api/sites', { config: baseConfig }, env);
    expect(sites.status).toBe(401);
    expect(((await sites.json()) as { code: string }).code).toBe('UNAUTHORIZED');

    const deploy = await deployRequest(app, env, 'unauth-site');
    expect(deploy.status).toBe(401);

    const del = await jsonPost(app, '/api/sites/foo/delete', { config: baseConfig }, env);
    expect(del.status).toBe(401);
  });

  test('keeps zero-auth local dev working when auth is not required', async () => {
    const app = createApp();
    const env = makeEnv({
      SHIPDROP_REQUIRE_AUTH: 'false',
      BETTER_AUTH_SECRET: undefined,
    });
    const sites = await jsonPost(app, '/api/sites', { config: baseConfig }, env);
    expect(sites.status).toBe(200);
  });
});

describe('stateless cross-instance OTP auth', () => {
  test('sends OTP on instance A, verifies on fresh instance B, and reuses session on both', async () => {
    const appA = createApp();
    const appB = createApp();
    const env = makeEnv();
    const email = 'dev@example.com';

    const { res: sendRes, otp, challengeCookie } = await sendOtp(appA, env, email);
    expect(sendRes.status).toBe(200);
    expect(otp).toMatch(/^\d{6}$/);
    expect(challengeCookie).toBeTruthy();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(email);

    const signInRes = await signInWithOtp(appB, env, email, otp!, challengeCookie!);
    expect(signInRes.status).toBe(200);
    const signInData = (await signInRes.json()) as {
      ok: boolean;
      authenticated: boolean;
      user: { email: string };
    };
    expect(signInData.ok).toBe(true);
    expect(signInData.authenticated).toBe(true);
    expect(signInData.user.email).toBe(email);

    const sessionCookie = sessionCookieHeader(signInRes);
    expect(sessionCookie).toContain('better-auth.session_token=');
    expect(sessionCookie).toContain('better-auth.session_data=');
    expect(findCookie(signInRes, 'shipdrop_otp_challenge')).toBeTruthy();

    // Status on instance A validates the Better Auth cookie with zero shared memory.
    const statusRes = await appA.request(
      '/api/auth/status',
      { headers: { cookie: sessionCookie } },
      env
    );
    const statusData = (await statusRes.json()) as {
      authenticated: boolean;
      user?: { email: string };
    };
    expect(statusData.authenticated).toBe(true);
    expect(statusData.user?.email).toBe(email);

    // CRUD succeeds on both fresh instances.
    const sitesRes = await jsonPost(appB, '/api/sites', { config: baseConfig }, env, sessionCookie);
    expect(sitesRes.status).toBe(200);

    const deployRes = await deployRequest(appA, env, 'cross-instance-site', sessionCookie);
    expect(deployRes.status).toBe(200);
    const deployData = (await deployRes.json()) as {
      ok: boolean;
      slug: string;
      emailNotification?: { sent: boolean; warning?: string };
    };
    expect(deployData.slug).toBe('cross-instance-site');
    expect(deployData.emailNotification?.sent).toBe(true);
    expect(sent.some((m) => m.subject.includes('cross-instance-site'))).toBe(true);

    const deleteRes = await jsonPost(
      appB,
      '/api/sites/cross-instance-site/delete',
      { config: baseConfig },
      env,
      sessionCookie
    );
    expect(deleteRes.status).toBe(200);
    const deleteData = (await deleteRes.json()) as {
      ok: boolean;
      emailNotification?: { sent: boolean };
    };
    expect(deleteData.emailNotification?.sent).toBe(true);
    expect(sent.some((m) => m.subject.toLowerCase().includes('deleted'))).toBe(true);
  });

  test('sign-out clears the session cookie', async () => {
    const app = createApp();
    const env = makeEnv();
    const email = 'signout@example.com';
    const { otp, challengeCookie } = await sendOtp(app, env, email);
    const signInRes = await signInWithOtp(app, env, email, otp!, challengeCookie!);
    const sessionCookie = sessionCookieHeader(signInRes);

    const out = await jsonPost(app, '/api/auth/sign-out', {}, env, sessionCookie);
    expect(out.status).toBe(200);
    const cleared = setCookiesFrom(out);
    expect(cleared.some((c) => c.includes('better-auth.session_token=') && c.includes('Max-Age=0'))).toBe(true);
  });
});

describe('ALLOWED_EMAILS enforcement', () => {
  test('blocks disallowed emails with 403 and alerts the admin', async () => {
    const app = createApp();
    const env = makeEnv({ ALLOWED_EMAILS: 'allowed@example.com, admin@example.com' });

    const { res } = await sendOtp(app, env, 'intruder@example.com');
    expect(res.status).toBe(403);
    const data = (await res.json()) as { ok: boolean; code: string; error: string };
    expect(data.ok).toBe(false);
    expect(data.code).toBe('EMAIL_NOT_ALLOWED');
    expect(sent.some((m) => m.to === 'allowed@example.com')).toBe(true);
  });

  test('allows an allowed email and rejects it immediately after removal from ALLOWED_EMAILS', async () => {
    const app = createApp();
    const email = 'allowed@example.com';
    const env = makeEnv({ ALLOWED_EMAILS: 'allowed@example.com, admin@example.com' });

    const { res, otp, challengeCookie } = await sendOtp(app, env, email);
    expect(res.status).toBe(200);
    const signInRes = await signInWithOtp(app, env, email, otp!, challengeCookie!);
    expect(signInRes.status).toBe(200);
    const sessionCookie = sessionCookieHeader(signInRes);

    const allowedSites = await jsonPost(app, '/api/sites', { config: baseConfig }, env, sessionCookie);
    expect(allowedSites.status).toBe(200);

    const revokedEnv = makeEnv({ ALLOWED_EMAILS: 'admin@example.com' });
    const revokedSites = await jsonPost(
      app,
      '/api/sites',
      { config: baseConfig },
      revokedEnv,
      sessionCookie
    );
    expect(revokedSites.status).toBe(403);
    const revokedData = (await revokedSites.json()) as { code: string };
    expect(revokedData.code).toBe('EMAIL_NOT_ALLOWED');
  });

  test('never leaks ALLOWED_EMAILS values in status for unauthenticated callers', async () => {
    const app = createApp();
    const env = makeEnv({ ALLOWED_EMAILS: 'secret-admin@example.com' });
    const res = await app.request('/api/auth/status', undefined, env);
    const text = await res.text();
    expect(text).not.toContain('secret-admin@example.com');
    const data = JSON.parse(text) as { mode: string; configValid: boolean };
    expect(data.mode).toBe('restricted');
    expect(data.configValid).toBe(true);
  });
});

describe('malformed ALLOWED_EMAILS', () => {
  test('reports structured 500 errors on status, OTP send, and CRUD routes', async () => {
    const app = createApp();
    const env = makeEnv({
      ALLOWED_EMAILS: 'alice@example.com,',
      RESEND_ALERT_EMAIL: 'alerts@example.com',
    });

    const statusRes = await app.request('/api/auth/status', undefined, env);
    expect(statusRes.status).toBe(200);
    const statusData = (await statusRes.json()) as {
      ok: boolean;
      configValid: boolean;
      configError?: string;
      mode: string;
    };
    expect(statusData.ok).toBe(true);
    expect(statusData.configValid).toBe(false);
    expect(statusData.mode).toBe('invalid');
    expect(statusData.configError).toBeTruthy();

    const send = await sendOtp(app, env, 'alice@example.com');
    expect(send.res.status).toBe(500);
    const sendData = (await send.res.json()) as {
      ok: boolean;
      code: string;
      error: string;
      details: string[];
      invalidTokens: Array<{ index: number; value: string; reason: string }>;
      expectedFormat: string;
    };
    expect(sendData.ok).toBe(false);
    expect(sendData.code).toBe('MALFORMED_ALLOWED_EMAILS');
    expect(sendData.error).toBeTruthy();
    expect(sendData.details.length).toBeGreaterThan(0);
    expect(sendData.invalidTokens.some((t) => t.index === 2)).toBe(true);
    expect(sendData.expectedFormat).toBe('alice@example.com, bob@example.com');

    const sites = await jsonPost(app, '/api/sites', { config: baseConfig }, env);
    expect(sites.status).toBe(500);
    const sitesData = (await sites.json()) as { code: string; invalidTokens: unknown[] };
    expect(sitesData.code).toBe('MALFORMED_ALLOWED_EMAILS');
    expect(sitesData.invalidTokens.length).toBeGreaterThan(0);

    expect(sent.some((m) => m.to === 'alice@example.com' || m.to === 'alerts@example.com')).toBe(true);
  });
});

describe('SHIPDROP_REQUIRE_AUTH=false disables auth in production', () => {
  for (const flag of ['false', '0', 'off', ' FALSE ']) {
    test(`flag ${JSON.stringify(flag)} turns auth off with NODE_ENV=production and VERCEL=1`, async () => {
      const app = createApp();
      const env = makeEnv({
        NODE_ENV: 'production',
        VERCEL: '1',
        CF_PAGES: '1',
        SHIPDROP_REQUIRE_AUTH: flag,
        BETTER_AUTH_SECRET: undefined,
      });
      const status = await app.request('/api/auth/status', {}, env as never);
      expect(status.status).toBe(200);
      const body = (await status.json()) as { authRequired: boolean };
      expect(body.authRequired).toBe(false);

      const sites = await jsonPost(app, '/api/sites', { config: baseConfig }, env);
      expect(sites.status).toBe(200);

      const bad = await jsonPost(app, '/api/test-connection', {}, env);
      expect(bad.status).toBe(400);
    });
  }

  test('auth stays on in production when the flag is unset, and true re-enables it', async () => {
    const app = createApp();
    const prod = makeEnv({ NODE_ENV: 'production', VERCEL: '1', SHIPDROP_REQUIRE_AUTH: undefined });
    const s1 = await app.request('/api/auth/status', {}, prod as never);
    expect(((await s1.json()) as { authRequired: boolean }).authRequired).toBe(true);
    const on = makeEnv({ SHIPDROP_REQUIRE_AUTH: 'true' });
    const sites = await jsonPost(app, '/api/sites', { config: baseConfig }, on);
    expect(sites.status).toBe(401);
  });
});
