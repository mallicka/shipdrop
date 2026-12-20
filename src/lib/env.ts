export interface RuntimeEnv {
  NODE_ENV?: string;
  VERCEL?: string;
  CF_PAGES?: string;
  SHIPDROP_REQUIRE_AUTH?: string;
  ALLOWED_EMAILS?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  RESEND_ALERT_EMAIL?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  SHIPDROP_PUBLIC_BASE_URL?: string;
  SHIPDROP_SITE_ROUTING_MODE?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_OAUTH_SECRET?: string;
}

export const DEFAULT_RESEND_FROM_EMAIL = 'ShipDrop <shipdrop@cliniqx.ai>';

const ENV_KEYS = [
  'NODE_ENV',
  'VERCEL',
  'CF_PAGES',
  'SHIPDROP_REQUIRE_AUTH',
  'ALLOWED_EMAILS',
  'RESEND_API_KEY',
  'RESEND_FROM_EMAIL',
  'RESEND_ALERT_EMAIL',
  'BETTER_AUTH_SECRET',
  'BETTER_AUTH_URL',
  'SHIPDROP_PUBLIC_BASE_URL',
  'SHIPDROP_SITE_ROUTING_MODE',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
  'GITHUB_OAUTH_SECRET',
] as const;

type EnvKey = (typeof ENV_KEYS)[number];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function stringValue(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' ? value : String(value);
}

/**
 * Read runtime environment values from a Hono context's `c.env` (Cloudflare
 * Workers bindings/secrets) merged over `process.env` (Bun/Node/Vercel).
 * Uses only Web-standard and guarded globals so it is portable everywhere.
 */
export function getRuntimeEnv(c?: { env?: unknown }): RuntimeEnv {
  const processEnv =
    typeof process !== 'undefined' && process && process.env
      ? asRecord(process.env)
      : {};
  const bindings = asRecord(c?.env);
  const merged: Record<string, unknown> = { ...processEnv };
  for (const [key, value] of Object.entries(bindings)) {
    if (value !== undefined) merged[key] = value;
  }

  const env: RuntimeEnv = {};
  for (const key of ENV_KEYS) {
    const value = stringValue(merged, key as EnvKey);
    if (value !== undefined) env[key] = value;
  }
  env.RESEND_FROM_EMAIL = env.RESEND_FROM_EMAIL?.trim() || DEFAULT_RESEND_FROM_EMAIL;
  return env;
}

export function isAuthRequired(env: RuntimeEnv): boolean {
  const flag = env.SHIPDROP_REQUIRE_AUTH?.trim().toLowerCase();
  // Explicit opt-out wins over NODE_ENV=production, VERCEL=1 and CF_PAGES=1.
  if (flag === 'false' || flag === '0' || flag === 'off') return false;
  if (env.SHIPDROP_REQUIRE_AUTH === 'true') return true;
  if (
    env.NODE_ENV === 'production' ||
    env.VERCEL === '1' ||
    env.CF_PAGES === '1'
  ) {
    return true;
  }
  return false;
}
