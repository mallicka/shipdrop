import { betterAuth } from 'better-auth';
import { emailOTP } from 'better-auth/plugins';
import type { RuntimeEnv } from './env.js';

export const OTP_COOKIE_NAME = 'shipdrop_otp_challenge';
export const OTP_TTL_SECONDS = 600;
export const MAX_OTP_ATTEMPTS = 5;
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

const CHALLENGE_AAD = 'shipdrop-otp-challenge-v1';

export interface AuthUser {
  email: string;
}

export interface OtpChallengePayload {
  v: 1;
  email: string;
  otp: string;
  iat: number;
  exp: number;
  attempts: number;
}

export interface VerifyOtpResultOk {
  ok: true;
  payload: OtpChallengePayload;
}

export interface VerifyOtpResultError {
  ok: false;
  code:
    | 'OTP_CHALLENGE_INVALID'
    | 'OTP_EXPIRED'
    | 'OTP_EMAIL_MISMATCH'
    | 'OTP_TOO_MANY_ATTEMPTS'
    | 'INVALID_OTP';
  message: string;
  attempts?: number;
  updatedToken?: string;
}

export type VerifyOtpResult = VerifyOtpResultOk | VerifyOtpResultError;

interface BetterAuthApiShape {
  sendVerificationOTP(input: {
    body: { email: string; type: 'sign-in' };
    headers: Headers;
  }): Promise<unknown>;
  createVerificationOTP(input: {
    body: { email: string; type: 'sign-in' };
    headers?: Headers;
  }): Promise<string>;
  signInEmailOTP(input: {
    body: Record<string, unknown>;
    headers: Headers;
    returnHeaders: true;
  }): Promise<{ headers: Headers; response: { user?: { email?: string } } }>;
  getSession(input: {
    headers: Headers;
  }): Promise<{ user?: { email?: string } } | null>;
}

export function getAuthSecret(env: RuntimeEnv): string {
  const secret = env.BETTER_AUTH_SECRET?.trim();
  if (!secret) {
    throw new Error(
      'BETTER_AUTH_SECRET is not configured. Set BETTER_AUTH_SECRET to a random string of at least 32 characters.'
    );
  }
  return secret;
}

export function resolveBaseUrl(env: RuntimeEnv, requestUrl: string): string {
  const configured = env.BETTER_AUTH_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  try {
    return new URL(requestUrl).origin;
  } catch {
    return 'http://localhost';
  }
}

export function createAuthInstance(
  env: RuntimeEnv,
  opts: {
    baseURL: string;
    generateOTP?: () => string;
    sendVerificationOTP?: (data: {
      email: string;
      otp: string;
      type: string;
    }) => Promise<void> | void;
  }
) {
  const secret = getAuthSecret(env);
  const otpOptions: Parameters<typeof emailOTP>[0] = {
    otpLength: 6,
    expiresIn: OTP_TTL_SECONDS,
    storeOTP: 'encrypted',
    sendVerificationOTP: async ({ email, otp, type }) => {
      if (opts.sendVerificationOTP) {
        await opts.sendVerificationOTP({ email, otp, type });
      }
    },
  };
  if (opts.generateOTP) {
    const generate = opts.generateOTP;
    otpOptions.generateOTP = () => generate();
  }
  return betterAuth({
    secret,
    baseURL: opts.baseURL,
    trustedOrigins: [opts.baseURL],
    telemetry: { enabled: false },
    rateLimit: { enabled: false },
    emailAndPassword: { enabled: false },
    session: {
      expiresIn: SESSION_TTL_SECONDS,
      cookieCache: {
        enabled: true,
        strategy: 'jwe',
        refreshCache: true,
        maxAge: SESSION_TTL_SECONDS,
      },
    },
    plugins: [emailOTP(otpOptions)],
  });
}

function apiOf(auth: ReturnType<typeof createAuthInstance>): BetterAuthApiShape {
  return auth.api as unknown as BetterAuthApiShape;
}

function getSetCookies(headers: Headers): string[] {
  const withMethod = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withMethod.getSetCookie === 'function') {
    return withMethod.getSetCookie();
  }
  const raw = headers.get('set-cookie');
  if (!raw) return [];
  return raw.split(/,(?=\s*[^;=]+=)/).map((part) => part.trim());
}

/**
 * Generate and email a sign-in OTP through Better Auth's emailOTP plugin.
 * The generated code is returned so it can be sealed into a stateless
 * encrypted challenge cookie.
 */
export async function sendOtpViaBetterAuth(
  env: RuntimeEnv,
  input: {
    email: string;
    baseURL: string;
    headers: Headers;
    sendOtp: (data: { email: string; otp: string; type: string }) => Promise<void> | void;
  }
): Promise<{ otp: string }> {
  let otp = '';
  let sendError: unknown = null;
  const auth = createAuthInstance(env, {
    baseURL: input.baseURL,
    sendVerificationOTP: async (data) => {
      otp = data.otp;
      try {
        await input.sendOtp(data);
      } catch (error) {
        sendError = error;
        throw error;
      }
    },
  });
  const api = apiOf(auth);
  await api.sendVerificationOTP({
    body: { email: input.email, type: 'sign-in' },
    headers: input.headers,
  });
  if (sendError) throw sendError;
  if (!otp) throw new Error('Better Auth did not generate a verification code.');
  return { otp };
}

/**
 * Issue a Better Auth stateless session after we verified the OTP challenge.
 * The fresh auth instance has its own in-memory verification store, so the
 * verified OTP is seeded there before calling Better Auth's native flow.
 * The resulting signed session cookies validate on any other instance.
 */
export async function signInWithVerifiedOtp(
  env: RuntimeEnv,
  input: {
    email: string;
    otp: string;
    baseURL: string;
    headers: Headers;
    name?: string;
  }
): Promise<{ user: AuthUser; setCookies: string[] }> {
  const auth = createAuthInstance(env, {
    baseURL: input.baseURL,
    generateOTP: () => input.otp,
  });
  const api = apiOf(auth);
  await api.createVerificationOTP({
    body: { email: input.email, type: 'sign-in' },
    headers: input.headers,
  });
  const body: Record<string, unknown> = { email: input.email, otp: input.otp };
  if (input.name) body.name = input.name;
  const result = await api.signInEmailOTP({
    body,
    headers: input.headers,
    returnHeaders: true,
  });
  const setCookies = getSetCookies(result.headers);
  const email = result.response?.user?.email || input.email;
  return { user: { email: email.toLowerCase() }, setCookies };
}

export async function getAuthUser(
  env: RuntimeEnv,
  request: Request
): Promise<AuthUser | null> {
  try {
    const baseURL = resolveBaseUrl(env, request.url);
    const auth = createAuthInstance(env, { baseURL });
    const api = apiOf(auth);
    const session = await api.getSession({ headers: request.headers });
    const email = session?.user?.email;
    if (!email) return null;
    return { email: email.toLowerCase() };
  } catch (error) {
    console.error('ShipDrop session validation failed:', error);
    return null;
  }
}

/* ---------- Stateless encrypted OTP challenge cookie (Web Crypto) ---------- */

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importChallengeKey(secret: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`shipdrop-otp-challenge-key:${secret}`)
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function createOtpChallengeToken(
  secret: string,
  input: { email: string; otp: string; ttlSeconds?: number }
): Promise<string> {
  const now = Date.now();
  const ttl = input.ttlSeconds ?? OTP_TTL_SECONDS;
  return sealChallengePayload(secret, {
    v: 1,
    email: input.email.trim().toLowerCase(),
    otp: input.otp,
    iat: now,
    exp: now + ttl * 1000,
    attempts: 0,
  });
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function sealChallengePayload(
  secret: string,
  payload: OtpChallengePayload
): Promise<string> {
  const key = await importChallengeKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(CHALLENGE_AAD);
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(data)
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ciphertext))}`;
}

export async function readOtpChallengeToken(
  secret: string,
  token: string | undefined | null
): Promise<OtpChallengePayload | null> {
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') return null;
    const iv = base64UrlToBytes(parts[1]);
    const ciphertext = base64UrlToBytes(parts[2]);
    if (iv.length !== 12 || ciphertext.length === 0) return null;
    const key = await importChallengeKey(secret);
    const aad = new TextEncoder().encode(CHALLENGE_AAD);
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
      },
      key,
      toArrayBuffer(ciphertext)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as Partial<OtpChallengePayload>;
    if (
      parsed.v !== 1 ||
      typeof parsed.email !== 'string' ||
      typeof parsed.otp !== 'string' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.iat !== 'number'
    ) {
      return null;
    }
    return {
      v: 1,
      email: parsed.email.toLowerCase(),
      otp: parsed.otp,
      iat: parsed.iat,
      exp: parsed.exp,
      attempts: typeof parsed.attempts === 'number' ? parsed.attempts : 0,
    };
  } catch {
    return null;
  }
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < length; i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

export async function verifyOtpChallenge(
  secret: string,
  token: string | undefined | null,
  input: { email: string; otp: string }
): Promise<VerifyOtpResult> {
  const payload = await readOtpChallengeToken(secret, token);
  if (!payload) {
    return {
      ok: false,
      code: 'OTP_CHALLENGE_INVALID',
      message: 'No active verification code. Request a new code.',
    };
  }
  if (payload.exp < Date.now()) {
    return {
      ok: false,
      code: 'OTP_EXPIRED',
      message: 'Your verification code has expired. Request a new code.',
    };
  }
  if (payload.email !== input.email.trim().toLowerCase()) {
    return {
      ok: false,
      code: 'OTP_EMAIL_MISMATCH',
      message: 'This code was sent to a different email address. Request a new code.',
    };
  }
  if (payload.attempts >= MAX_OTP_ATTEMPTS) {
    return {
      ok: false,
      code: 'OTP_TOO_MANY_ATTEMPTS',
      message: 'Too many incorrect attempts. Request a new code.',
      attempts: payload.attempts,
    };
  }
  if (!timingSafeEqualStrings(payload.otp, input.otp.trim())) {
    const attempts = payload.attempts + 1;
    if (attempts >= MAX_OTP_ATTEMPTS) {
      return {
        ok: false,
        code: 'OTP_TOO_MANY_ATTEMPTS',
        message: 'Too many incorrect attempts. Request a new code.',
        attempts,
      };
    }
    const updatedToken = await sealChallengePayload(secret, { ...payload, attempts });
    return {
      ok: false,
      code: 'INVALID_OTP',
      message: 'That code is not correct. Check the email and try again.',
      attempts,
      updatedToken,
    };
  }
  return { ok: true, payload };
}

export function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function buildOtpChallengeCookie(
  token: string,
  opts: { secure: boolean; maxAge?: number }
): string {
  const parts = [
    `${OTP_COOKIE_NAME}=${token}`,
    `Max-Age=${opts.maxAge ?? OTP_TTL_SECONDS}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearOtpChallengeCookie(secure: boolean): string {
  const parts = [
    `${OTP_COOKIE_NAME}=`,
    'Max-Age=0',
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

const SESSION_COOKIE_NAMES = [
  'better-auth.session_token',
  'better-auth.session_data',
  'better-auth.account_data',
  'better-auth.dont_remember',
];

export function buildSessionClearCookies(secure: boolean): string[] {
  const cookies: string[] = [];
  for (const baseName of SESSION_COOKIE_NAMES) {
    const names = networkSafeNames(baseName, secure);
    for (const name of names) {
      const parts = [
        `${name}=`,
        'Max-Age=0',
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
      ];
      if (secure) parts.push('Secure');
      cookies.push(parts.join('; '));
    }
  }
  return cookies;
}

function networkSafeNames(baseName: string, secure: boolean): string[] {
  return secure ? [`__Secure-${baseName}`, baseName] : [baseName, `__Secure-${baseName}`];
}

export function isSecureRequest(request: Request, env: RuntimeEnv): boolean {
  try {
    if (new URL(request.url).protocol === 'https:') return true;
  } catch {
    // Ignore malformed URLs.
  }
  return env.NODE_ENV === 'production';
}
