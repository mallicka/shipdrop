import { Hono, type Context } from 'hono';
import { UI_HTML } from './ui.js';
import {
  deleteSite,
  deploySite,
  formatStorageError,
  listSites,
  renameSite,
  SiteConflictError,
  SiteNotFoundError,
  StorageConfigError,
  testConnection,
  validateStorageConfig,
} from './lib/s3.js';
import { handleSiteProxy } from './lib/site-proxy.js';
import {
  generateSlug,
  normalizeFiles,
  NormalizeError,
  sanitizeSlug,
} from './lib/normalize.js';
import type { InputFile, StorageConfig } from './lib/types.js';
import { getRuntimeEnv, isAuthRequired, type RuntimeEnv } from './lib/env.js';
import {
  isEmailAllowed,
  parseAllowedEmails,
  validateEmail,
  type ParsedAllowedEmailsInvalid,
} from './lib/allowed-emails.js';
import {
  sendAuthErrorAlert,
  sendDeleteNotification,
  sendDeployNotification,
  sendOtpEmail,
  sendRenameNotification,
} from './lib/email.js';
import {
  buildOtpChallengeCookie,
  buildSessionClearCookies,
  clearOtpChallengeCookie,
  createOtpChallengeToken,
  getAuthSecret,
  getAuthUser,
  getCookieValue,
  isSecureRequest,
  OTP_COOKIE_NAME,
  OTP_TTL_SECONDS,
  resolveBaseUrl,
  sendOtpViaBetterAuth,
  signInWithVerifiedOtp,
  verifyOtpChallenge,
  type AuthUser,
} from './lib/auth.js';

type JsonObject = Record<string, unknown>;
type AppBindings = { Bindings: RuntimeEnv };
type AppContext = Context<AppBindings>;

function jsonResponse(
  body: unknown,
  status: number,
  cookies: string[] = []
): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
  });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

function jsonError(message: string, status: number) {
  return jsonResponse({ ok: false, error: message }, status);
}

async function readJsonBody(request: Request): Promise<JsonObject> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new StorageConfigError('Invalid JSON body');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new StorageConfigError('JSON body must be an object');
  }
  return body as JsonObject;
}

function parseStorageConfig(raw: unknown): StorageConfig {
  const error = validateStorageConfig(raw);
  if (error) throw new StorageConfigError(error);
  const c = raw as Record<string, unknown>;
  return {
    endpoint: typeof c.endpoint === 'string' ? c.endpoint : undefined,
    region: String(c.region).trim(),
    bucket: String(c.bucket).trim(),
    accessKeyId: String(c.accessKeyId).trim(),
    secretAccessKey: String(c.secretAccessKey),
    forcePathStyle:
      typeof c.forcePathStyle === 'boolean' ? c.forcePathStyle : undefined,
    publicBaseUrl:
      typeof c.publicBaseUrl === 'string' ? c.publicBaseUrl : undefined,
  };
}

function parseEnv(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null || raw === '') return {};
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new StorageConfigError('env must be valid JSON');
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new StorageConfigError('env must be a JSON object');
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const trimmedKey = key.trim();
    if (!trimmedKey) {
      throw new StorageConfigError('env keys must not be empty');
    }
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      result[trimmedKey] = String(val);
    } else if (val === null || val === undefined) {
      result[trimmedKey] = '';
    } else {
      throw new StorageConfigError(`env value for ${trimmedKey} must be a string`);
    }
  }
  return result;
}

interface UploadedFileLike {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function isFileLike(value: unknown): value is UploadedFileLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === 'function' &&
    typeof (value as { name?: unknown }).name === 'string'
  );
}

function malformedAllowedEmailsBody(parsed: ParsedAllowedEmailsInvalid): JsonObject {
  return {
    ok: false,
    code: 'MALFORMED_ALLOWED_EMAILS',
    error: parsed.error,
    details: parsed.details,
    invalidTokens: parsed.invalidTokens,
    validEmailsFound: parsed.validEmailsFound,
    expectedFormat: parsed.expectedFormat,
  };
}

function alertRecipient(env: RuntimeEnv, parsed: ParsedAllowedEmailsInvalid | ReturnType<typeof parseAllowedEmails>): string {
  if (parsed.ok && parsed.mode === 'restricted' && parsed.emails.length > 0) {
    return parsed.emails[0];
  }
  return env.RESEND_ALERT_EMAIL?.trim() || '';
}

async function alertMalformedAllowedEmails(
  env: RuntimeEnv,
  parsed: ParsedAllowedEmailsInvalid
): Promise<void> {
  const to = parsed.validEmailsFound[0] || env.RESEND_ALERT_EMAIL?.trim() || '';
  await sendAuthErrorAlert({
    to,
    kind: 'malformed_allowed_emails',
    summary: 'ALLOWED_EMAILS configuration is invalid',
    details: [parsed.error, ...parsed.details],
    timestamp: new Date().toISOString(),
    env,
  });
}

async function alertUnauthorized(
  env: RuntimeEnv,
  parsed: ReturnType<typeof parseAllowedEmails>,
  input: { kind: string; summary: string; details: string[]; attemptedEmail?: string }
): Promise<void> {
  const to = alertRecipient(env, parsed);
  await sendAuthErrorAlert({
    to,
    kind: input.kind,
    summary: input.summary,
    details: input.details,
    attemptedEmail: input.attemptedEmail,
    timestamp: new Date().toISOString(),
    env,
  });
}

interface AuthCheckOk {
  ok: true;
  user: AuthUser | null;
  env: RuntimeEnv;
}

async function enforceAuth(c: AppContext): Promise<AuthCheckOk | Response> {
  const env = getRuntimeEnv(c);
  if (!isAuthRequired(env)) {
    return { ok: true, user: null, env };
  }
  const parsed = parseAllowedEmails(env.ALLOWED_EMAILS);
  if (!parsed.ok) {
    await alertMalformedAllowedEmails(env, parsed);
    return jsonResponse(malformedAllowedEmailsBody(parsed), 500);
  }
  const user = await getAuthUser(env, c.req.raw);
  if (!user) {
    await alertUnauthorized(env, parsed, {
      kind: 'unauthorized_api_access',
      summary: 'An unauthenticated API request was blocked',
      details: [`Path: ${new URL(c.req.url).pathname}`],
    });
    return jsonResponse(
      {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Authentication required. Please sign in with your email.',
      },
      401
    );
  }
  if (!isEmailAllowed(user.email, parsed)) {
    await alertUnauthorized(env, parsed, {
      kind: 'email_not_allowed',
      summary: 'A signed-in email is not allowed to access ShipDrop',
      attemptedEmail: user.email,
      details: [`Path: ${new URL(c.req.url).pathname}`],
    });
    return jsonResponse(
      {
        ok: false,
        code: 'EMAIL_NOT_ALLOWED',
        error: 'This email address is not allowed to access ShipDrop.',
      },
      403
    );
  }
  return { ok: true, user, env };
}

export function createApp() {
  const app = new Hono<AppBindings>();

  app.get('/', (c) => {
    return c.html(UI_HTML);
  });

  app.get('/health', (c) => {
    return c.json({
      ok: true,
      service: 'shipdrop',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/auth/status', async (c) => {
    const env = getRuntimeEnv(c);
    const parsed = parseAllowedEmails(env.ALLOWED_EMAILS);
    const authRequired = isAuthRequired(env);
    const body: JsonObject = {
      ok: true,
      authRequired,
      configValid: parsed.ok,
      mode: parsed.mode,
      authenticated: false,
      publicSitesEnabled: Boolean(env.SHIPDROP_PUBLIC_BASE_URL?.trim()),
    };
    if (!parsed.ok) {
      body.configError = parsed.error;
      body.details = parsed.details;
      body.invalidTokens = parsed.invalidTokens;
      body.expectedFormat = parsed.expectedFormat;
      return jsonResponse(body, 200);
    }
    if (authRequired) {
      const user = await getAuthUser(env, c.req.raw);
      if (user && isEmailAllowed(user.email, parsed)) {
        body.authenticated = true;
        body.user = { email: user.email };
      }
    }
    return jsonResponse(body, 200);
  });

  app.post('/api/auth/email-otp/send-verification-otp', async (c) => {
    let body: JsonObject;
    try {
      body = await readJsonBody(c.req.raw);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      throw error;
    }
    const env = getRuntimeEnv(c);
    const parsed = parseAllowedEmails(env.ALLOWED_EMAILS);
    if (!parsed.ok) {
      await alertMalformedAllowedEmails(env, parsed);
      return jsonResponse(malformedAllowedEmailsBody(parsed), 500);
    }
    const emailInput = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const validated = validateEmail(emailInput);
    if (!validated.ok) {
      return jsonResponse(
        { ok: false, code: 'INVALID_EMAIL', error: validated.reason },
        400
      );
    }
    const email = validated.value.toLowerCase();
    if (!isEmailAllowed(email, parsed)) {
      await alertUnauthorized(env, parsed, {
        kind: 'email_not_allowed',
        summary: 'A sign-in was attempted with an email that is not allowed',
        attemptedEmail: email,
        details: ['The email address is not present in ALLOWED_EMAILS.'],
      });
      return jsonResponse(
        {
          ok: false,
          code: 'EMAIL_NOT_ALLOWED',
          error:
            'This email address is not allowed to sign in. Contact the ShipDrop administrator.',
        },
        403
      );
    }

    const baseURL = resolveBaseUrl(env, c.req.url);
    try {
      const { otp } = await sendOtpViaBetterAuth(env, {
        email,
        baseURL,
        headers: c.req.raw.headers,
        sendOtp: async ({ otp: code }) => {
          await sendOtpEmail({ to: email, otp: code, appUrl: baseURL, env });
        },
      });
      const secret = getAuthSecret(env);
      const challengeToken = await createOtpChallengeToken(secret, { email, otp });
      const cookie = buildOtpChallengeCookie(challengeToken, {
        secure: isSecureRequest(c.req.raw, env),
      });
      return jsonResponse(
        {
          ok: true,
          sent: true,
          message: 'Verification code sent. Check your email.',
          expiresIn: OTP_TTL_SECONDS,
        },
        200,
        [cookie]
      );
    } catch (error) {
      console.error('ShipDrop OTP send failed:', error);
      const message = error instanceof Error ? error.message : String(error);
      const code = /BETTER_AUTH_SECRET/.test(message)
        ? 'AUTH_CONFIG_ERROR'
        : 'EMAIL_SEND_FAILED';
      return jsonResponse({ ok: false, code, error: message }, 500);
    }
  });

  app.post('/api/auth/sign-in/email-otp', async (c) => {
    let body: JsonObject;
    try {
      body = await readJsonBody(c.req.raw);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      throw error;
    }
    const env = getRuntimeEnv(c);
    const parsed = parseAllowedEmails(env.ALLOWED_EMAILS);
    if (!parsed.ok) {
      await alertMalformedAllowedEmails(env, parsed);
      return jsonResponse(malformedAllowedEmailsBody(parsed), 500);
    }
    const emailInput = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const validated = validateEmail(emailInput);
    if (!validated.ok) {
      return jsonResponse(
        { ok: false, code: 'INVALID_EMAIL', error: validated.reason },
        400
      );
    }
    const email = validated.value.toLowerCase();
    if (!isEmailAllowed(email, parsed)) {
      await alertUnauthorized(env, parsed, {
        kind: 'email_not_allowed',
        summary: 'A sign-in was attempted with an email that is not allowed',
        attemptedEmail: email,
        details: ['The email address is not present in ALLOWED_EMAILS.'],
      });
      return jsonResponse(
        {
          ok: false,
          code: 'EMAIL_NOT_ALLOWED',
          error:
            'This email address is not allowed to sign in. Contact the ShipDrop administrator.',
        },
        403
      );
    }
    const otp = typeof body.otp === 'string' ? body.otp.trim() : '';
    if (!/^\d{6}$/.test(otp)) {
      return jsonResponse(
        {
          ok: false,
          code: 'INVALID_OTP_FORMAT',
          error: 'Enter the 6-digit code from your email.',
        },
        400
      );
    }

    const secure = isSecureRequest(c.req.raw, env);
    const cookieHeader = c.req.header('cookie');
    const token = getCookieValue(cookieHeader, OTP_COOKIE_NAME);
    if (!token) {
      return jsonResponse(
        {
          ok: false,
          code: 'OTP_CHALLENGE_INVALID',
          error: 'No active verification code. Request a new code.',
        },
        401
      );
    }

    let secret: string;
    try {
      secret = getAuthSecret(env);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return jsonResponse(
        { ok: false, code: 'AUTH_CONFIG_ERROR', error: message },
        500
      );
    }

    const verification = await verifyOtpChallenge(secret, token, { email, otp });
    if (!verification.ok) {
      const cookies: string[] = [];
      if (verification.updatedToken) {
        cookies.push(
          buildOtpChallengeCookie(verification.updatedToken, { secure })
        );
      } else if (
        verification.code === 'OTP_TOO_MANY_ATTEMPTS' ||
        verification.code === 'OTP_EXPIRED' ||
        verification.code === 'OTP_CHALLENGE_INVALID'
      ) {
        cookies.push(clearOtpChallengeCookie(secure));
      }
      return jsonResponse(
        {
          ok: false,
          code: verification.code,
          error: verification.message,
          ...(verification.attempts !== undefined
            ? { attempts: verification.attempts }
            : {}),
        },
        401,
        cookies
      );
    }

    const baseURL = resolveBaseUrl(env, c.req.url);
    try {
      const result = await signInWithVerifiedOtp(env, {
        email,
        otp,
        baseURL,
        headers: c.req.raw.headers,
        name: typeof body.name === 'string' ? body.name : undefined,
      });
      const cookies = [...result.setCookies, clearOtpChallengeCookie(secure)];
      return jsonResponse(
        {
          ok: true,
          authenticated: true,
          user: { email: result.user.email },
        },
        200,
        cookies
      );
    } catch (error) {
      console.error('ShipDrop OTP sign-in failed:', error);
      return jsonResponse(
        {
          ok: false,
          code: 'SIGN_IN_FAILED',
          error: 'Could not complete sign in. Request a new code and try again.',
        },
        500
      );
    }
  });

  app.post('/api/auth/sign-out', async (c) => {
    const env = getRuntimeEnv(c);
    const secure = isSecureRequest(c.req.raw, env);
    const cookies = [
      ...buildSessionClearCookies(secure),
      clearOtpChallengeCookie(secure),
    ];
    return jsonResponse({ ok: true, signedOut: true }, 200, cookies);
  });

  app.post('/api/test-connection', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const result = await testConnection(config);
      return c.json(result);
    } catch (error) {
      if (error instanceof StorageConfigError) {
        return jsonError(error.message, 400);
      }
      return jsonError(formatStorageError(error), 502);
    }
  });

  app.post('/api/deploy', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      let form: Awaited<ReturnType<typeof c.req.raw.formData>>;
      try {
        form = await c.req.raw.formData();
      } catch {
        return jsonError('Expected multipart/form-data body', 400);
      }

      const configField = form.get('config');
      if (typeof configField !== 'string' || !configField.trim()) {
        return jsonError('Missing config field', 400);
      }
      let configRaw: unknown;
      try {
        configRaw = JSON.parse(configField);
      } catch {
        return jsonError('config must be valid JSON', 400);
      }
      const config = parseStorageConfig(configRaw);

      const slugField = form.get('slug');
      let slug: string;
      if (typeof slugField === 'string' && slugField.trim() !== '') {
        slug = sanitizeSlug(slugField);
        if (!slug) {
          return jsonError('slug contains no valid characters', 400);
        }
      } else {
        slug = generateSlug();
      }

      const env = parseEnv(form.get('env') ?? undefined);

      const uploaded = form
        .getAll('files')
        .filter(isFileLike) as unknown as UploadedFileLike[];
      if (uploaded.length === 0) {
        return jsonError('At least one file is required', 400);
      }

      let paths: string[] | null = null;
      const pathsField = form.get('paths');
      if (typeof pathsField === 'string' && pathsField.trim() !== '') {
        let parsedPaths: unknown;
        try {
          parsedPaths = JSON.parse(pathsField);
        } catch {
          return jsonError('paths must be valid JSON', 400);
        }
        if (
          !Array.isArray(parsedPaths) ||
          parsedPaths.some((p) => typeof p !== 'string')
        ) {
          return jsonError('paths must be an array of strings', 400);
        }
        paths = parsedPaths as string[];
      }

      const inputFiles: InputFile[] = [];
      for (let i = 0; i < uploaded.length; i++) {
        const file = uploaded[i];
        const path = paths?.[i] ?? file.name;
        const data = new Uint8Array(await file.arrayBuffer());
        inputFiles.push({ path, data });
      }

      let normalized;
      try {
        normalized = normalizeFiles(inputFiles);
      } catch (error) {
        if (error instanceof NormalizeError) {
          return jsonError(error.message, 400);
        }
        throw error;
      }

      const result = await deploySite(config, {
        slug,
        files: normalized,
        env,
      });

      const responseBody: JsonObject = { ...result };
      if (auth.user) {
        const emailNotification = await sendDeployNotification({
          to: auth.user.email,
          slug: result.slug,
          publicUrl: result.publicUrl,
          fileCount: result.fileCount,
          totalBytes: result.totalBytes,
          envKeys: result.envKeys,
          deployerEmail: auth.user.email,
          timestamp: result.createdAt,
          env: auth.env,
        });
        responseBody.emailNotification = emailNotification;
      }
      return jsonResponse(responseBody, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) {
        return jsonError(error.message, 400);
      }
      return jsonError(formatStorageError(error), 502);
    }
  });

  app.post('/api/sites', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const sites = await listSites(config);
      return c.json({ ok: true, sites });
    } catch (error) {
      if (error instanceof StorageConfigError) {
        return jsonError(error.message, 400);
      }
      return jsonError(formatStorageError(error), 502);
    }
  });

  const handleRename = async (c: AppContext): Promise<Response> => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config ?? body.storage);
      const oldParam = c.req.param('slug') ?? '';
      const oldSlug = sanitizeSlug(oldParam);
      if (!oldSlug || oldSlug !== oldParam) {
        return jsonError('Invalid slug', 400);
      }
      const newRaw = body.newSlug;
      if (typeof newRaw !== 'string') {
        return jsonError('newSlug is required', 400);
      }
      const newSlug = sanitizeSlug(newRaw);
      if (!newSlug || newSlug !== newRaw) {
        return jsonError('Invalid new slug', 400);
      }
      if (newSlug === oldSlug) {
        return jsonError('New slug must be different from the current slug', 400);
      }

      const result = await renameSite(config, oldSlug, newSlug);
      const responseBody: JsonObject = { ...result };
      if (auth.user) {
        const emailNotification = await sendRenameNotification({
          to: auth.user.email,
          oldSlug: result.oldSlug,
          newSlug: result.slug,
          publicUrl: result.publicUrl,
          movedCount: result.movedCount,
          actorEmail: auth.user.email,
          timestamp: result.updatedAt,
          env: auth.env,
        });
        responseBody.emailNotification = emailNotification;
      }
      return jsonResponse(responseBody, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) {
        return jsonError(error.message, 400);
      }
      if (error instanceof SiteNotFoundError) {
        return jsonError(error.message, 404);
      }
      if (error instanceof SiteConflictError) {
        return jsonError(error.message, 409);
      }
      return jsonError(formatStorageError(error), 502);
    }
  };

  app.patch('/api/sites/:slug', handleRename);
  app.post('/api/sites/:slug/rename', handleRename);

  // Public site routing. Never protected by the auth gate.
  for (const method of ['GET', 'HEAD'] as const) {
    app.on(method, '/sites/:slug', (c) =>
      handleSiteProxy(c.req.raw, getRuntimeEnv(c))
    );
    app.on(method, '/sites/:slug/*', (c) =>
      handleSiteProxy(c.req.raw, getRuntimeEnv(c))
    );
  }

  app.post('/api/sites/:slug/delete', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const slugParam = c.req.param('slug');
      const slug = sanitizeSlug(slugParam);
      if (!slug || slug !== slugParam) {
        return jsonError('Invalid slug', 400);
      }
      const result = await deleteSite(config, slug);

      const responseBody: JsonObject = { ...result };
      if (auth.user) {
        const emailNotification = await sendDeleteNotification({
          to: auth.user.email,
          slug: result.slug,
          deletedCount: result.deletedCount,
          actorEmail: auth.user.email,
          timestamp: new Date().toISOString(),
          env: auth.env,
        });
        responseBody.emailNotification = emailNotification;
      }
      return jsonResponse(responseBody, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) {
        return jsonError(error.message, 400);
      }
      return jsonError(formatStorageError(error), 502);
    }
  });

  app.notFound((c) => jsonError('Not found', 404));

  app.onError((error, c) => {
    console.error('Unhandled ShipDrop error:', error);
    return jsonError('Internal server error', 500);
  });

  return app;
}

const app = createApp();

export { app };
export default app;
