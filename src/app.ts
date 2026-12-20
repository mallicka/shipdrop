import { Hono, type Context } from 'hono';
import { UI_HTML } from './client-bundle.generated.js';
import {
  activateSiteVersion,
  checkSlugAvailability,
  deletePreview,
  deleteSite,
  deleteSiteVersion,
  deployPreview,
  deploySite,
  formatStorageError,
  getSiteEnvVars,
  listPreviews,
  listSiteVersions,
  listSites,
  PreviewNotFoundError,
  registerGitHubSite,
  renameSite,
  setSiteEnvVars,
  SiteConflictError,
  SiteNotFoundError,
  StorageConfigError,
  testConnection,
  validateAndNormalizeEnvVars,
  validateStorageConfig,
  VersionActiveError,
  VersionNotFoundError,
} from './lib/s3.js';
import {
  buildGitHubNewWorkflowUrl,
  buildStorageSecretsMap,
  checkWorkflowExists,
  commitWorkflowFile,
  detectGithubRepo,
  dispatchGithubWorkflow,
  exchangeGithubCode,
  fetchGithubUser,
  generateShipDropWorkflow,
  getGithubRunLogs,
  isWorkflowPermissionError,
  listGithubRepos,
  listGithubWorkflowRuns,
  readGithubSession,
  sealGithubSession,
  syncGitHubRepoVariables,
  syncRepoSecrets,
  testGithubConnection,
  type GithubSessionPayload,
  type SyncRepoSecretsResult,
} from './lib/github.js';
import {
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  injectSeoMetadata,
} from './lib/seo.js';
import {
  APPLE_TOUCH_ICON_PNG_BASE64,
  FAVICON_SVG,
  OG_IMAGE_PNG_BASE64,
  decodeBase64Bytes,
} from './og-assets.generated.js';
import { handleSiteProxy } from './lib/site-proxy.js';
import {
  generateSlug,
  normalizeFiles,
  NormalizeError,
  sanitizeSlug,
} from './lib/normalize.js';
import type { GitHubSiteLink, InputFile, StorageConfig } from './lib/types.js';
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

async function syncStorageSecretsBestEffort(
  accessToken: string,
  owner: string,
  repo: string,
  config: StorageConfig
): Promise<SyncRepoSecretsResult> {
  try {
    return await syncRepoSecrets(
      accessToken,
      owner,
      repo,
      buildStorageSecretsMap(config)
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      synced: [],
      failed: [],
      reason,
      githubSecretsUrl: `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/settings/secrets/actions`,
      requiredSecretNames: Object.keys(buildStorageSecretsMap(config)),
    };
  }
}

function explicitEnvVarKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((key): key is string => typeof key === 'string');
}

function toDotenvText(envVars: Record<string, string>): string {
  return Object.keys(envVars)
    .sort()
    .map((key) => {
      const value = String(envVars[key] ?? '');
      if (value === '' || /[\s#"'\\]/.test(value)) {
        return `${key}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
      }
      return `${key}=${value}`;
    })
    .join('\n');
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

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function errorStatus(error: unknown): number | null {
  if (error instanceof SiteNotFoundError) return 404;
  if (error instanceof SiteConflictError) return 409;
  if (error instanceof VersionNotFoundError) return 404;
  if (error instanceof VersionActiveError) return 400;
  if (error instanceof PreviewNotFoundError) return 404;
  const status = (error as { status?: unknown })?.status;
  return typeof status === 'number' ? status : null;
}

function githubErrorResponse(error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  const status = /401|Bad credentials|Requires authentication/i.test(message)
    ? 401
    : /404|Not Found/i.test(message)
      ? 404
      : 502;
  return jsonError(message, status);
}

function slugConflictResponse(slug: string, error: SiteConflictError): Response {
  return jsonResponse(
    {
      ok: false,
      code: 'SLUG_CONFLICT',
      error: error.message,
      slug,
      suggestedSlug: error.suggestedSlug,
    },
    409
  );
}

interface FormDataLike { get(name: string): unknown; getAll(name: string): unknown[]; }

async function readUploadedFiles(form: FormDataLike): Promise<{ ok: true; files: InputFile[] } | { ok: false; error: string }> {
  const uploaded = form
    .getAll('files')
    .filter(isFileLike) as unknown as UploadedFileLike[];
  if (uploaded.length === 0) {
    return { ok: false, error: 'At least one file is required' };
  }
  let paths: string[] | null = null;
  const pathsField = form.get('paths');
  if (typeof pathsField === 'string' && pathsField.trim() !== '') {
    let parsedPaths: unknown;
    try {
      parsedPaths = JSON.parse(pathsField);
    } catch {
      return { ok: false, error: 'paths must be valid JSON' };
    }
    if (!Array.isArray(parsedPaths) || parsedPaths.some((p) => typeof p !== 'string')) {
      return { ok: false, error: 'paths must be an array of strings' };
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
  return { ok: true, files: inputFiles };
}

const GH_SESSION_COOKIE = 'shipdrop_gh_session';
const GH_STATE_COOKIE = 'shipdrop_gh_state';

function githubOAuthConfigured(env: RuntimeEnv): boolean {
  return Boolean(
    env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()
  );
}

function githubOAuthSecret(env: RuntimeEnv): string {
  return (
    env.GITHUB_OAUTH_SECRET?.trim() ||
    env.BETTER_AUTH_SECRET?.trim() ||
    'shipdrop-github-oauth-fallback-secret'
  );
}

export function createApp() {
  const app = new Hono<AppBindings>();

  const requestOrigin = (c: AppContext): string => new URL(c.req.url).origin;

  app.get('/', (c) => {
    return c.html(injectSeoMetadata(UI_HTML, requestOrigin(c)));
  });

  app.get('/health', (c) => {
    return c.json({
      ok: true,
      service: 'shipdrop',
      timestamp: new Date().toISOString(),
    });
  });

  /* ---------- Public SEO, AEO and brand assets ---------- */

  app.get('/robots.txt', (c) => {
    return new Response(buildRobotsTxt(requestOrigin(c)), {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  });

  app.get('/sitemap.xml', (c) => {
    return new Response(buildSitemapXml(requestOrigin(c)), {
      status: 200,
      headers: { 'content-type': 'application/xml; charset=utf-8' },
    });
  });

  app.get('/llms.txt', (c) => {
    return new Response(buildLlmsTxt(requestOrigin(c)), {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  });

  const brandAssetHeaders = {
    'cache-control': 'public, max-age=86400',
  };

  app.get('/favicon.svg', (c) => {
    return new Response(FAVICON_SVG, {
      status: 200,
      headers: { 'content-type': 'image/svg+xml', ...brandAssetHeaders },
    });
  });

  app.get('/favicon.ico', () => {
    const bytes = decodeBase64Bytes(APPLE_TOUCH_ICON_PNG_BASE64);
    return new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'image/png', ...brandAssetHeaders },
    });
  });

  app.get('/apple-touch-icon.png', () => {
    const bytes = decodeBase64Bytes(APPLE_TOUCH_ICON_PNG_BASE64);
    return new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'image/png', ...brandAssetHeaders },
    });
  });

  app.get('/og-image.png', () => {
    const bytes = decodeBase64Bytes(OG_IMAGE_PNG_BASE64);
    return new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'image/png', ...brandAssetHeaders },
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

      const noteField = form.get('note');
      const sourceField = form.get('source');
      const commitField = form.get('commitSha');
      const modeField = form.get('mode');
      const mode = modeField === 'create' || modeField === 'update' ? modeField : undefined;
      const autoResolveField = form.get('autoResolveSlug');
      const autoResolveSlug =
        autoResolveField === 'true' || autoResolveField === '1';
      let githubField: GitHubSiteLink | undefined;
      const githubRaw = form.get('github');
      if (typeof githubRaw === 'string' && githubRaw.trim()) {
        try {
          const parsed = JSON.parse(githubRaw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            githubField = parsed as GitHubSiteLink;
          }
        } catch {
          return jsonError('github must be valid JSON', 400);
        }
      }
      const result = await deploySite(config, {
        slug,
        files: normalized,
        env,
        note: typeof noteField === 'string' && noteField.trim() ? noteField.trim() : undefined,
        source: sourceField === 'github' ? 'github' : 'upload',
        commitSha:
          typeof commitField === 'string' && commitField.trim() ? commitField.trim() : undefined,
        mode,
        autoResolveSlug,
        github: githubField,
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
      if (error instanceof SiteConflictError) {
        return slugConflictResponse(error.slug, error);
      }
      if (error instanceof StorageConfigError) {
        return jsonError(error.message, 400);
      }
      return jsonError(formatStorageError(error), 502);
    }
  });

  app.post('/api/sites/check-slug', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      if (typeof body.slug !== 'string') {
        return jsonError('slug is required', 400);
      }
      const slug = sanitizeSlug(body.slug);
      if (!slug) {
        return jsonError('slug contains no valid characters', 400);
      }
      const result = await checkSlugAvailability(config, slug);
      return jsonResponse(result, 200);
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

      let targetSlug = newSlug;
      if (body.autoResolveSlug === true) {
        const availability = await checkSlugAvailability(config, newSlug);
        targetSlug = availability.suggestedSlug;
      }
      const result = await renameSite(config, oldSlug, targetSlug);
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
        return slugConflictResponse(error.slug, error);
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

  /* ---------- Version management ---------- */

  const parseSiteSlug = (rawParam: string): string | null => {
    const slug = sanitizeSlug(rawParam);
    if (!slug || slug !== rawParam) return null;
    return slug;
  };

  app.post('/api/sites/:slug/versions/list', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const slug = parseSiteSlug(c.req.param('slug') ?? '');
      if (!slug) return jsonError('Invalid slug', 400);
      const result = await listSiteVersions(config, slug);
      return jsonResponse(result, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      const status = errorStatus(error);
      if (status) return jsonError((error as Error).message, status);
      return jsonError(formatStorageError(error), 502);
    }
  });

  /* ---------- Per-site environment variables ---------- */

  app.post('/api/sites/:slug/env/get', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const slug = parseSiteSlug(c.req.param('slug') ?? '');
      if (!slug) return jsonError('Invalid slug', 400);
      const result = await getSiteEnvVars(config, slug);
      return jsonResponse(result, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      const status = errorStatus(error);
      if (status) return jsonError((error as Error).message, status);
      return jsonError(formatStorageError(error), 502);
    }
  });

  const handleSetSiteEnv = async (c: AppContext): Promise<Response> => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const slug = parseSiteSlug(c.req.param('slug') ?? '');
      if (!slug) return jsonError('Invalid slug', 400);
      let normalized: Record<string, string>;
      try {
        normalized = validateAndNormalizeEnvVars(body.envVars);
      } catch (validationError) {
        return jsonError(
          validationError instanceof Error ? validationError.message : String(validationError),
          400
        );
      }
      const result = await setSiteEnvVars(config, slug, normalized);
      return jsonResponse(result, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      const status = errorStatus(error);
      if (status) return jsonError((error as Error).message, status);
      return jsonError(formatStorageError(error), 502);
    }
  };

  app.put('/api/sites/:slug/env', handleSetSiteEnv);
  app.post('/api/sites/:slug/env', handleSetSiteEnv);

  const handleActivateVersion = async (c: AppContext): Promise<Response> => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const slug = parseSiteSlug(c.req.param('slug') ?? '');
      if (!slug) return jsonError('Invalid slug', 400);
      const versionId = c.req.param('versionId') ?? '';
      const result = await activateSiteVersion(config, slug, versionId);
      return jsonResponse(result, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      const status = errorStatus(error);
      if (status) return jsonError((error as Error).message, status);
      return jsonError(formatStorageError(error), 502);
    }
  };

  app.post('/api/sites/:slug/versions/:versionId/activate', handleActivateVersion);

  const handleDeleteVersion = async (c: AppContext): Promise<Response> => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const slug = parseSiteSlug(c.req.param('slug') ?? '');
      if (!slug) return jsonError('Invalid slug', 400);
      const versionId = c.req.param('versionId') ?? '';
      const result = await deleteSiteVersion(config, slug, versionId);
      return jsonResponse(result, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      const status = errorStatus(error);
      if (status) return jsonError((error as Error).message, status);
      return jsonError(formatStorageError(error), 502);
    }
  };

  app.delete('/api/sites/:slug/versions/:versionId', handleDeleteVersion);
  app.post('/api/sites/:slug/versions/:versionId/delete', handleDeleteVersion);

  /* ---------- Preview deployments ---------- */

  app.post('/api/sites/:slug/previews/list', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const slug = parseSiteSlug(c.req.param('slug') ?? '');
      if (!slug) return jsonError('Invalid slug', 400);
      const previews = await listPreviews(config, slug);
      return jsonResponse({ ok: true, slug, previews }, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      const status = errorStatus(error);
      if (status) return jsonError((error as Error).message, status);
      return jsonError(formatStorageError(error), 502);
    }
  });

  app.post('/api/sites/:slug/previews/:previewId', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const slug = parseSiteSlug(c.req.param('slug') ?? '');
      if (!slug) return jsonError('Invalid slug', 400);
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
      const env = parseEnv(form.get('env') ?? undefined);
      const uploaded = await readUploadedFiles(form);
      if (!uploaded.ok) return jsonError(uploaded.error, 400);
      let normalized;
      try {
        normalized = normalizeFiles(uploaded.files);
      } catch (error) {
        if (error instanceof NormalizeError) return jsonError(error.message, 400);
        throw error;
      }
      const branchField = form.get('branch');
      const prField = form.get('prNumber');
      const commitField = form.get('commitSha');
      const prNumber =
        typeof prField === 'string' && prField.trim() !== '' && Number.isFinite(Number(prField))
          ? Number(prField)
          : undefined;
      const preview = await deployPreview(config, {
        slug,
        previewId: c.req.param('previewId') ?? '',
        files: normalized,
        env,
        branch: typeof branchField === 'string' && branchField.trim() ? branchField.trim() : undefined,
        prNumber,
        commitSha:
          typeof commitField === 'string' && commitField.trim() ? commitField.trim() : undefined,
      });
      return jsonResponse({ ok: true, ...preview }, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      const status = errorStatus(error);
      if (status) return jsonError((error as Error).message, status);
      return jsonError(formatStorageError(error), 502);
    }
  });

  const handleDeletePreview = async (c: AppContext): Promise<Response> => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const slug = parseSiteSlug(c.req.param('slug') ?? '');
      if (!slug) return jsonError('Invalid slug', 400);
      const previewId = c.req.param('previewId') ?? '';
      const result = await deletePreview(config, slug, previewId);
      return jsonResponse(result, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      const status = errorStatus(error);
      if (status) return jsonError((error as Error).message, status);
      return jsonError(formatStorageError(error), 502);
    }
  };

  app.delete('/api/sites/:slug/previews/:previewId', handleDeletePreview);
  app.post('/api/sites/:slug/previews/:previewId/delete', handleDeletePreview);

  /* ---------- GitHub OAuth, framework detection, Actions ---------- */

  const getGithubSession = async (c: AppContext): Promise<GithubSessionPayload | null> => {
    const env = getRuntimeEnv(c);
    const token = getCookieValue(c.req.header('cookie'), GH_SESSION_COOKIE);
    return readGithubSession(githubOAuthSecret(env), token);
  };

  const requireGithubSession = async (
    c: AppContext
  ): Promise<GithubSessionPayload | Response> => {
    const session = await getGithubSession(c);
    if (!session) {
      return jsonError('GitHub is not connected. Sign in with GitHub first.', 401);
    }
    return session;
  };

  app.get('/api/github/status', async (c) => {
    const env = getRuntimeEnv(c);
    const configured = githubOAuthConfigured(env);
    const session = configured ? await getGithubSession(c) : null;
    const body: JsonObject = {
      ok: true,
      configured,
      connected: Boolean(session),
    };
    if (session) body.user = session.user;
    return jsonResponse(body, 200);
  });

  app.get('/api/github/login', (c) => {
    const env = getRuntimeEnv(c);
    if (!githubOAuthConfigured(env)) {
      return jsonError(
        'GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.',
        503
      );
    }
    const origin = new URL(c.req.url).origin;
    const redirectUri = `${origin}/api/github/callback`;
    const stateBytes = crypto.getRandomValues(new Uint8Array(24));
    let state = '';
    for (let i = 0; i < stateBytes.length; i++) {
      state += stateBytes[i].toString(16).padStart(2, '0');
    }
    const secure = isSecureRequest(c.req.raw, env);
    const stateCookie =
      `${GH_STATE_COOKIE}=${state}; Max-Age=600; Path=/; HttpOnly; SameSite=Lax` +
      (secure ? '; Secure' : '');
    const location =
      `https://github.com/login/oauth/authorize` +
      `?client_id=${encodeURIComponent(env.GITHUB_CLIENT_ID!.trim())}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&scope=repo,workflow&state=${state}`;
    return new Response(null, {
      status: 302,
      headers: { location, 'set-cookie': stateCookie },
    });
  });

  app.get('/api/github/callback', async (c) => {
    const env = getRuntimeEnv(c);
    if (!githubOAuthConfigured(env)) {
      return jsonError(
        'GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.',
        503
      );
    }
    const url = new URL(c.req.url);
    const state = url.searchParams.get('state') ?? '';
    const cookieState = getCookieValue(c.req.header('cookie'), GH_STATE_COOKIE) ?? '';
    if (!state || !cookieState || !safeEqual(state, cookieState)) {
      return jsonError('Invalid or missing GitHub OAuth state', 400);
    }
    const code = url.searchParams.get('code') ?? '';
    if (!code) return jsonError('Missing GitHub OAuth code', 400);
    try {
      const origin = url.origin;
      const accessToken = await exchangeGithubCode({
        clientId: env.GITHUB_CLIENT_ID!.trim(),
        clientSecret: env.GITHUB_CLIENT_SECRET!.trim(),
        code,
        redirectUri: `${origin}/api/github/callback`,
      });
      const user = await fetchGithubUser(accessToken);
      const sessionToken = await sealGithubSession(githubOAuthSecret(env), {
        accessToken,
        user,
      });
      const secure = isSecureRequest(c.req.raw, env);
      const sessionCookie =
        `${GH_SESSION_COOKIE}=${sessionToken}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax` +
        (secure ? '; Secure' : '');
      const clearState =
        `${GH_STATE_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax` +
        (secure ? '; Secure' : '');
      const headers = new Headers({ location: '/?github=connected' });
      headers.append('set-cookie', sessionCookie);
      headers.append('set-cookie', clearState);
      return new Response(null, { status: 302, headers });
    } catch (error) {
      return jsonError(
        error instanceof Error ? error.message : 'GitHub OAuth callback failed',
        502
      );
    }
  });

  app.post('/api/github/logout', (c) => {
    const env = getRuntimeEnv(c);
    const secure = isSecureRequest(c.req.raw, env);
    const clear =
      `${GH_SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax` +
      (secure ? '; Secure' : '');
    return jsonResponse({ ok: true, connected: false }, 200, [clear]);
  });

  app.post('/api/github/workflow/preview', async (c) => {
    try {
      const body = await readJsonBody(c.req.raw);
      const slug = sanitizeSlug(
        typeof body.slug === 'string' && body.slug.trim() ? body.slug : 'my-site'
      ) || 'my-site';
      const workflow = generateShipDropWorkflow({
        slug,
        branch:
          typeof body.branch === 'string' && body.branch.trim()
            ? body.branch.trim()
            : 'main',
        installCommand:
          typeof body.installCommand === 'string' ? body.installCommand : '',
        buildCommand:
          typeof body.buildCommand === 'string' ? body.buildCommand : '',
        outputDir:
          typeof body.outputDir === 'string' && body.outputDir.trim()
            ? body.outputDir.trim()
            : '.',
        enablePreviews: body.enablePreviews !== false,
        shipdropUrl:
          typeof body.shipdropUrl === 'string' ? body.shipdropUrl : undefined,
        envVarKeys: explicitEnvVarKeys(body.envVarKeys),
      });
      return jsonResponse(workflow as unknown as JsonObject, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      return jsonError(formatStorageError(error), 502);
    }
  });

  const handleGithubTest = async (c: AppContext): Promise<Response> => {
    const session = await getGithubSession(c);
    if (!session) {
      return jsonResponse(
        {
          ok: false,
          connected: false,
          error: 'Not connected to GitHub. Click Connect GitHub first.',
        },
        401
      );
    }
    try {
      const result = await testGithubConnection(session.accessToken);
      return jsonResponse(result as unknown as JsonObject, 200);
    } catch (error) {
      return githubErrorResponse(error);
    }
  };

  app.get('/api/github/test', handleGithubTest);
  app.post('/api/github/test', handleGithubTest);

  app.post('/api/github/import', async (c) => {
    const auth = await enforceAuth(c);
    if (auth instanceof Response) return auth;
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const owner = typeof body.owner === 'string' ? body.owner.trim() : '';
      const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
      if (!owner || !repo) {
        return jsonError('owner and repo are required', 400);
      }
      const rawSlug =
        typeof body.slug === 'string' && body.slug.trim() ? body.slug : repo;
      const slug = sanitizeSlug(rawSlug);
      if (!slug) {
        return jsonError('slug contains no valid characters', 400);
      }
      const branch =
        typeof body.branch === 'string' && body.branch.trim()
          ? body.branch.trim()
          : 'main';
      const installCommand =
        typeof body.installCommand === 'string' ? body.installCommand : '';
      const buildCommand =
        typeof body.buildCommand === 'string' ? body.buildCommand : '';
      const outputDir =
        typeof body.outputDir === 'string' && body.outputDir.trim()
          ? body.outputDir.trim()
          : '.';
      const enablePreviews = body.enablePreviews !== false;
      const autoResolveSlug = body.autoResolveSlug === true;
      const triggerDispatch = body.triggerDispatch !== false;
      const allowDuplicateRepo = body.allowDuplicateRepo === true;
      const framework =
        typeof body.framework === 'string' && body.framework.trim()
          ? body.framework.trim()
          : undefined;
      const fullName = `${owner}/${repo}`;

      const sites = await listSites(config);
      const existing = sites.find(
        (site) =>
          site.github?.fullName?.toLowerCase() === fullName.toLowerCase()
      );
      if (existing && !allowDuplicateRepo) {
        return jsonResponse(
          {
            ok: false,
            code: 'REPO_ALREADY_IMPORTED',
            error: `${fullName} is already imported as "${existing.slug}". Open that site or import another copy.`,
            existingSlug: existing.slug,
          },
          409
        );
      }

      const workflowPath = '.github/workflows/shipdrop.yml';
      const github: GitHubSiteLink = {
        owner,
        repo,
        fullName,
        branch,
        workflowPath,
        ...(framework ? { framework } : {}),
        installCommand,
        buildCommand,
        outputDir,
        enablePreviews,
      };

      let registered: Awaited<ReturnType<typeof registerGitHubSite>>;
      try {
        registered = await registerGitHubSite(config, {
          slug,
          github,
          autoResolveSlug,
        });
      } catch (error) {
        if (error instanceof SiteConflictError) {
          return slugConflictResponse(error.slug, error);
        }
        throw error;
      }

      let savedEnvKeys: string[] = [];
      try {
        const envResult = await getSiteEnvVars(config, registered.slug);
        savedEnvKeys = envResult.envKeys;
      } catch {
        savedEnvKeys = [];
      }
      const envVarKeys = Array.from(
        new Set([...savedEnvKeys, ...explicitEnvVarKeys(body.envVarKeys)])
      );
      const shipdropUrl =
        auth.env.SHIPDROP_PUBLIC_BASE_URL?.trim() || new URL(c.req.url).origin;
      const workflow = generateShipDropWorkflow({
        slug: registered.slug,
        branch,
        installCommand,
        buildCommand,
        outputDir,
        enablePreviews,
        shipdropUrl,
        envVarKeys,
      });
      const secretsResult =
        body.syncSecrets !== false
          ? await syncStorageSecretsBestEffort(
              session.accessToken,
              owner,
              repo,
              config
            )
          : undefined;
      let committed: Awaited<ReturnType<typeof commitWorkflowFile>>;
      try {
        committed = await commitWorkflowFile({
          accessToken: session.accessToken,
          owner,
          repo,
          branch,
          yaml: workflow.yaml,
        });
      } catch (error) {
        if (isWorkflowPermissionError(error)) {
          const workflowReason =
            error instanceof Error ? error.message : String(error);
          return jsonResponse(
            {
              ok: true,
              slug: registered.slug,
              publicUrl: registered.publicUrl,
              workflowCommitted: false,
              needsManualWorkflow: true,
              workflowReason,
              workflowPath,
              workflowYaml: workflow.yaml,
              oneClickAddUrl: buildGitHubNewWorkflowUrl({
                owner,
                repo,
                branch,
                workflowYaml: workflow.yaml,
              }),
              branch,
              owner,
              repo,
              dispatched: false,
              github: registered.github,
              ...(secretsResult ? { secretsResult } : {}),
            },
            200
          );
        }
        throw error;
      }

      let dispatched = false;
      let dispatchWarning: string | undefined;
      if (triggerDispatch) {
        try {
          await dispatchGithubWorkflow({
            accessToken: session.accessToken,
            owner,
            repo,
            branch,
          });
          dispatched = true;
        } catch (error) {
          dispatchWarning =
            error instanceof Error ? error.message : String(error);
        }
      }

      const finalBranch = committed.branch || branch;
      const finalWorkflowPath = committed.path || workflowPath;
      const workflowUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(finalBranch)}/${finalWorkflowPath}`;
      return jsonResponse(
        {
          ok: true,
          slug: registered.slug,
          publicUrl: registered.publicUrl,
          workflowPath: finalWorkflowPath,
          workflowUrl,
          dispatched,
          ...(dispatchWarning ? { dispatchWarning } : {}),
          ...(secretsResult ? { secretsResult } : {}),
          github: {
            ...registered.github,
            branch: finalBranch,
            workflowPath: finalWorkflowPath,
          },
        },
        200
      );
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      if (error instanceof SiteConflictError) {
        return slugConflictResponse(error.slug, error);
      }
      return githubErrorResponse(error);
    }
  });

  app.get('/api/github/repos', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const repos = await listGithubRepos(session.accessToken);
      return jsonResponse(repos as unknown as JsonObject, 200);
    } catch (error) {
      return githubErrorResponse(error);
    }
  });

  app.get('/api/github/repos/:owner/:repo/detect', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const branch = new URL(c.req.url).searchParams.get('branch') || undefined;
      const detection = await detectGithubRepo(
        session.accessToken,
        c.req.param('owner') ?? '',
        c.req.param('repo') ?? '',
        undefined,
        branch
      );
      return jsonResponse(detection as unknown as JsonObject, 200);
    } catch (error) {
      return githubErrorResponse(error);
    }
  });

  app.post('/api/github/repos/:owner/:repo/workflow', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const body = await readJsonBody(c.req.raw);
      const owner = c.req.param('owner') ?? '';
      const repo = c.req.param('repo') ?? '';
      const branch =
        typeof body.branch === 'string' && body.branch.trim()
          ? body.branch.trim()
          : undefined;
      let yaml = typeof body.yaml === 'string' ? body.yaml : '';
      if (!yaml) {
        const slug = sanitizeSlug(
          typeof body.slug === 'string' && body.slug.trim() ? body.slug : repo
        ) || 'my-site';
        let savedEnvKeys: string[] = [];
        if (body.config && typeof body.slug === 'string' && body.slug.trim()) {
          try {
            const config = parseStorageConfig(body.config);
            const safeSlug = parseSiteSlug(body.slug.trim());
            if (safeSlug) {
              const envResult = await getSiteEnvVars(config, safeSlug);
              savedEnvKeys = envResult.envKeys;
            }
          } catch {
            savedEnvKeys = [];
          }
        }
        const envVarKeys = Array.from(
          new Set([...savedEnvKeys, ...explicitEnvVarKeys(body.envVarKeys)])
        );
        yaml = generateShipDropWorkflow({
          slug,
          branch: branch ?? 'main',
          installCommand:
            typeof body.installCommand === 'string' ? body.installCommand : '',
          buildCommand:
            typeof body.buildCommand === 'string' ? body.buildCommand : '',
          outputDir:
            typeof body.outputDir === 'string' && body.outputDir.trim()
              ? body.outputDir.trim()
              : '.',
          enablePreviews: body.enablePreviews !== false,
          shipdropUrl:
            typeof body.shipdropUrl === 'string' ? body.shipdropUrl : undefined,
          envVarKeys,
        }).yaml;
      }
      let secretsResult: SyncRepoSecretsResult | undefined;
      if (body.config && body.syncSecrets !== false) {
        const config = parseStorageConfig(body.config);
        secretsResult = await syncStorageSecretsBestEffort(
          session.accessToken,
          owner,
          repo,
          config
        );
      }
      let result: Awaited<ReturnType<typeof commitWorkflowFile>>;
      try {
        result = await commitWorkflowFile({
          accessToken: session.accessToken,
          owner,
          repo,
          branch,
          yaml,
        });
      } catch (error) {
        if (isWorkflowPermissionError(error)) {
          const message = error instanceof Error ? error.message : String(error);
          const fallbackBranch = branch || 'main';
          return jsonResponse(
            {
              ok: false,
              code: 'WORKFLOW_PERMISSION_REQUIRED',
              needsManualWorkflow: true,
              error: message,
              workflowPath: '.github/workflows/shipdrop.yml',
              workflowYaml: yaml,
              oneClickAddUrl: buildGitHubNewWorkflowUrl({
                owner,
                repo,
                branch: fallbackBranch,
                workflowYaml: yaml,
              }),
              branch: fallbackBranch,
              ...(secretsResult ? { secretsResult } : {}),
            },
            403
          );
        }
        throw error;
      }
      return jsonResponse(
        {
          ...result,
          ...(secretsResult ? { secretsResult } : {}),
        } as unknown as JsonObject,
        200
      );
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      return githubErrorResponse(error);
    }
  });

  app.post('/api/github/repos/:owner/:repo/sync-env', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const body = await readJsonBody(c.req.raw);
      const owner = c.req.param('owner') ?? '';
      const repo = c.req.param('repo') ?? '';
      let rawEnvVars: unknown = body.envVars;
      if (rawEnvVars === undefined && body.config && typeof body.slug === 'string') {
        const config = parseStorageConfig(body.config);
        const slug = parseSiteSlug(body.slug);
        if (!slug) return jsonError('Invalid slug', 400);
        const loaded = await getSiteEnvVars(config, slug);
        rawEnvVars = loaded.envVars;
      }
      let envVars: Record<string, string>;
      try {
        envVars = validateAndNormalizeEnvVars(rawEnvVars ?? {});
      } catch (validationError) {
        return jsonError(
          validationError instanceof Error ? validationError.message : String(validationError),
          400
        );
      }
      const envVarKeys = Object.keys(envVars).sort();
      const dotenvText = toDotenvText(envVars);
      const result = await syncGitHubRepoVariables(
        session.accessToken,
        owner,
        repo,
        envVars
      );
      return jsonResponse({ ...result, envVarKeys, dotenvText }, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      return githubErrorResponse(error);
    }
  });

  app.post('/api/github/repos/:owner/:repo/sync-secrets', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const body = await readJsonBody(c.req.raw);
      const config = parseStorageConfig(body.config);
      const owner = c.req.param('owner') ?? '';
      const repo = c.req.param('repo') ?? '';
      const secretsResult = await syncRepoSecrets(
        session.accessToken,
        owner,
        repo,
        buildStorageSecretsMap(config)
      );
      return jsonResponse({ secretsResult }, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      return githubErrorResponse(error);
    }
  });

  app.get('/api/github/repos/:owner/:repo/workflow-status', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const branch = new URL(c.req.url).searchParams.get('branch') || undefined;
      const status = await checkWorkflowExists(
        session.accessToken,
        c.req.param('owner') ?? '',
        c.req.param('repo') ?? '',
        branch
      );
      return jsonResponse(
        status.exists
          ? { ok: true, exists: true, ...(status.htmlUrl ? { htmlUrl: status.htmlUrl } : {}) }
          : { ok: true, exists: false },
        200
      );
    } catch (error) {
      return githubErrorResponse(error);
    }
  });

  app.post('/api/github/repos/:owner/:repo/verify-and-deploy', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const body = await readJsonBody(c.req.raw);
      const owner = c.req.param('owner') ?? '';
      const repo = c.req.param('repo') ?? '';
      const branch =
        typeof body.branch === 'string' && body.branch.trim()
          ? body.branch.trim()
          : 'main';
      const status = await checkWorkflowExists(
        session.accessToken,
        owner,
        repo,
        branch
      );
      if (!status.exists) {
        return jsonResponse(
          {
            ok: false,
            exists: false,
            error: `Workflow file .github/workflows/shipdrop.yml not found on branch ${branch} yet. Click Add Workflow on GitHub and commit it first.`,
          },
          404
        );
      }
      try {
        await dispatchGithubWorkflow({
          accessToken: session.accessToken,
          owner,
          repo,
          branch,
        });
        return jsonResponse({ ok: true, exists: true, dispatched: true }, 200);
      } catch (error) {
        const dispatchWarning =
          error instanceof Error ? error.message : String(error);
        return jsonResponse(
          {
            ok: true,
            exists: true,
            dispatched: false,
            dispatchWarning,
          },
          200
        );
      }
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      return githubErrorResponse(error);
    }
  });

  app.post('/api/github/repos/:owner/:repo/dispatch', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const body = await readJsonBody(c.req.raw);
      const branch =
        typeof body.branch === 'string' && body.branch.trim()
          ? body.branch.trim()
          : undefined;
      const result = await dispatchGithubWorkflow({
        accessToken: session.accessToken,
        owner: c.req.param('owner') ?? '',
        repo: c.req.param('repo') ?? '',
        branch,
      });
      return jsonResponse(result as unknown as JsonObject, 200);
    } catch (error) {
      if (error instanceof StorageConfigError) return jsonError(error.message, 400);
      return githubErrorResponse(error);
    }
  });

  app.get('/api/github/repos/:owner/:repo/runs', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const runs = await listGithubWorkflowRuns(
        session.accessToken,
        c.req.param('owner') ?? '',
        c.req.param('repo') ?? ''
      );
      return jsonResponse(runs as unknown as JsonObject, 200);
    } catch (error) {
      return githubErrorResponse(error);
    }
  });

  app.get('/api/github/repos/:owner/:repo/runs/:runId/logs', async (c) => {
    const session = await requireGithubSession(c);
    if (session instanceof Response) return session;
    try {
      const logs = await getGithubRunLogs({
        accessToken: session.accessToken,
        owner: c.req.param('owner') ?? '',
        repo: c.req.param('repo') ?? '',
        runId: c.req.param('runId') ?? '',
      });
      return jsonResponse(logs as unknown as JsonObject, 200);
    } catch (error) {
      return githubErrorResponse(error);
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
