# ShipDrop

Self-hosted static site publisher — a **Bun + Hono** clone of ship.page / Netlify Drop that deploys straight to S3, Cloudflare R2, or MinIO. ShipDrop is stateless: credentials and profiles live only in your browser (IndexedDB), and every API request creates a short-lived S3 client from the config you send.

Local development stays **zero-auth** and zero-storage. Production deployments can enable a **Better Auth email OTP gate** with strict `ALLOWED_EMAILS`, Resend email notifications, and stateless encrypted cookies that work across fresh serverless instances with no database.

## Features

- **Zero-auth local dev, optional production gate** — auth is off locally and turns on with `SHIPDROP_REQUIRE_AUTH=true`, `NODE_ENV=production`, `VERCEL=1`, or `CF_PAGES=1`.
- **Stateless Better Auth email OTP** — 6-digit codes by email, HTTP-only encrypted challenge cookie, Better Auth JWE session cookie cache, and zero database or shared memory. Sign in on one isolate and validate sessions on another.
- **Strict `ALLOWED_EMAILS`** — open when unset/empty; otherwise a strict comma-separated email list with actionable 500 errors and invalid-token details for separator mistakes, empty entries, or bad syntax. Re-checked on every request.
- **Resend notifications** — OTP emails, deploy/delete notifications, and auth/config alert emails with a 5-minute in-process dedupe cooldown.
- **Drag & drop publishing** — drop a single `.html` file, a folder (recursive traversal), or a `.zip` archive.
- **Normalization** — single HTML auto-renamed to `index.html`, common root folder stripped, zip extracted server-side with `fflate`, `__MACOSX/` and `.DS_Store` ignored, path traversal rejected.
- **Runtime environment injection** — safely injects `window.__ENV__` into every HTML file (escaped against `</script>` breakouts) and writes `env.js` at the site root.
- **Multi-profile storage settings** — IndexedDB-backed profiles with 1-click Local MinIO and Cloudflare R2 presets, AWS S3 support, connection test, and JSON import/export.
- **Deployed sites dashboard** — list, open, and delete sites stored under `sites/` in your bucket.
- **Portable Hono app** — runs natively on Bun, Vercel serverless functions, and Cloudflare Workers (`nodejs_compat`); no Bun-only APIs in `src/app.ts`, `src/lib/*`, `src/worker.ts`, or `api/index.ts`.
- **AWS CDK v2 stack** — private S3 bucket behind CloudFront with OAC, a URL-rewrite CloudFront Function, and a least-privilege deployer user.

## Project Structure

```
/workspace/shipdrop/
├── package.json
├── tsconfig.json
├── vercel.json
├── Dockerfile
├── docker-compose.yml
├── api/index.ts              # Vercel entrypoint (hono/vercel handle(app))
├── wrangler.toml             # Cloudflare Workers config
├── src/
│   ├── index.ts              # Bun native server entrypoint (PORT env, default 3000)
│   ├── worker.ts             # Cloudflare Workers entrypoint
│   ├── app.ts                # Hono app + API/auth routes + UI route
│   ├── ui.ts                 # Single-page HTML/CSS/JS UI
│   └── lib/
│       ├── types.ts
│       ├── mime.ts
│       ├── normalize.ts
│       ├── env-inject.ts
│       ├── env.ts            # Runtime env (c.env over process.env) + auth flags
│       ├── allowed-emails.ts # Strict ALLOWED_EMAILS parser/validator
│       ├── email.ts          # Resend OTP/deploy/delete/alert emails
│       ├── auth.ts           # Stateless Better Auth + encrypted OTP cookie
│       └── s3.ts
├── test/
│   ├── normalize.test.ts
│   ├── env-inject.test.ts
│   ├── allowed-emails.test.ts
│   ├── email.test.ts
│   ├── auth.test.ts
│   ├── mock-s3.ts
│   └── api.test.ts
└── infra/                    # AWS CDK v2 app
    ├── bin/infra.ts
    └── lib/shipdrop-stack.ts
```

## Quick Start (Local + MinIO)

```bash
# 1. Start MinIO (bucket "shipdrop" is created automatically with public read)
docker compose up -d minio minio-init

# 2. Run ShipDrop locally
bun install
bun run src/index.ts
# → http://localhost:3000
```

Or run everything, including ShipDrop, in Docker:

```bash
docker compose up --build
```

In the UI, click **Local MinIO Preset** (fills `http://localhost:9000`, `us-east-1`, `shipdrop`, `minioadmin`, `minioadmin`, force path style on, public base URL `http://localhost:9000/shipdrop`), click **Save Profile**, then **Test Connection** and drag in a site.

For Cloudflare R2, click **Cloudflare R2 Preset** (fills region `auto`, endpoint template `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, force path style off). Replace `<ACCOUNT_ID>`, add an R2 API token's Access Key ID and Secret Access Key, and set the Public Base URL to your `r2.dev` URL or custom domain.

MinIO console: http://localhost:9001 (`minioadmin` / `minioadmin`).

## API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/` | ShipDrop web UI |
| `GET` | `/health` | `{ ok: true, service: "shipdrop", timestamp }` |
| `GET` | `/api/auth/status` | Auth requirement, config validity, and current session status (never leaks `ALLOWED_EMAILS`) |
| `POST` | `/api/auth/email-otp/send-verification-otp` | JSON `{ email, type?: "sign-in" }` → emails a 6-digit code and sets encrypted HTTP-only challenge cookie |
| `POST` | `/api/auth/sign-in/email-otp` | JSON `{ email, otp }` → verifies the challenge cookie and sets Better Auth HTTP-only session cookies |
| `POST` | `/api/auth/sign-out` | Clears the session and challenge cookies |
| `POST` | `/api/test-connection` | JSON `{ config }` → verifies bucket access via `HeadBucket` (protected when auth is on) |
| `POST` | `/api/deploy` | `multipart/form-data`: `config`, `slug?`, `env?`, `paths?`, `files[]` (protected) |
| `POST` | `/api/sites` | JSON `{ config }` → list sites under `sites/` newest first (protected) |
| `POST` | `/api/sites/:slug/delete` | JSON `{ config }` → delete all objects under `sites/<slug>/` (protected) |

### StorageConfig

```json
{
  "endpoint": "http://localhost:9000",
  "region": "us-east-1",
  "bucket": "shipdrop",
  "accessKeyId": "minioadmin",
  "secretAccessKey": "minioadmin",
  "forcePathStyle": true,
  "publicBaseUrl": "http://localhost:9000/shipdrop"
}
```

`endpoint` may be omitted for AWS S3. `publicBaseUrl` may point to CloudFront or a custom domain. `forcePathStyle` defaults to `true` when an endpoint is set.

### Upload behavior

- A single `.html` file is renamed to `index.html`.
- A folder upload strips its common root directory and renames a single root HTML file to `index.html`.
- A single `.zip` file is extracted server-side; `__MACOSX/` and `.DS_Store` are dropped.
- Paths with `..`, leading `/`, or null bytes are rejected with `400`.
- Every HTML file gets a safe `window.__ENV__` script injected before `</head>`, and `env.js` is written at the site root.
- Objects are stored at `sites/<slug>/<path>` with accurate `Content-Type` and cache headers (`no-cache` for HTML/JSON/`env.js`, immutable for static assets).
- A manifest is written to `sites/<slug>/_shipdrop.json`.

## Production Authentication, ALLOWED_EMAILS & Resend

Auth is enabled automatically in production (`NODE_ENV=production`, `VERCEL=1`, or `CF_PAGES=1`) or explicitly with `SHIPDROP_REQUIRE_AUTH=true`. Set `SHIPDROP_REQUIRE_AUTH=false` to force zero-auth mode. When auth is on, all CRUD routes require a signed session and `ALLOWED_EMAILS` is enforced on every request. When auth is off, local dev stays zero-auth.

### Environment variables

| Variable | Description |
| --- | --- |
| `SHIPDROP_REQUIRE_AUTH` | `true` to force auth on, `false` to force it off. Otherwise production/VERCEL/CF_PAGES enables it. |
| `ALLOWED_EMAILS` | Optional. Unset/empty/whitespace = open mode (any email can sign in). Otherwise a strict comma-separated list: `alice@example.com, bob@example.com`. |
| `BETTER_AUTH_SECRET` | Required when auth routes run. Random string of at least 32 characters (for example `openssl rand -base64 32`). |
| `BETTER_AUTH_URL` | Optional public origin (for example `https://shipdrop.example.com`). Defaults to the request origin. |
| `RESEND_API_KEY` | Resend API key. Required for OTP and notifications. |
| `RESEND_FROM_EMAIL` | Sender address. Defaults to `ShipDrop <shipdrop@cliniqx.ai>`. |
| `RESEND_ALERT_EMAIL` | Optional fallback alert recipient for malformed config or unauthorized access. |

Never commit secrets. Set them in your hosting provider's environment settings.

### Stateless OTP and sessions

ShipDrop has no database. Better Auth runs with its stateless JWE cookie cache, and the OTP challenge is stored in an AES-GCM encrypted HTTP-only cookie derived from `BETTER_AUTH_SECRET` with Web Crypto. `send-verification-otp` can hit isolate A, `sign-in/email-otp` can hit isolate B, and later CRUD requests can hit isolate C with zero shared memory. `ALLOWED_EMAILS` is re-checked on every authenticated request, so removing an email revokes access immediately.

### Malformed `ALLOWED_EMAILS`

Common separator mistakes are rejected with actionable details: semicolons, newlines, pipes, whitespace-separated emails, leading/trailing/consecutive commas, invalid syntax, and missing TLDs. Status returns `configValid: false` plus the UI shows an `ALLOWED_EMAILS Configuration Error` panel. OTP and CRUD routes return HTTP 500 with `code: 'MALFORMED_ALLOWED_EMAILS'`, `details`, `invalidTokens`, `expectedFormat`, and send an alert email when Resend is configured. Disallowed emails get HTTP 403 `EMAIL_NOT_ALLOWED`, unauthenticated CRUD gets HTTP 401 `UNAUTHORIZED`, and alerts go to the first allowed email (or `RESEND_ALERT_EMAIL`).

### Resend notifications

- OTP email is required; a missing `RESEND_API_KEY` or Resend error returns a clear HTTP 500 `EMAIL_SEND_FAILED` message.
- Deploy and delete notifications are sent for authenticated requests and shown as `emailNotification: { sent, warning? }` in responses. Failures never break the deploy or delete.
- Auth alerts (malformed config, disallowed email, unauthorized access) never throw and are deduplicated by error hash for 5 minutes in-process.

## AWS Deployment with CDK

```bash
cd infra
npm install
npx cdk synth
npx cdk deploy
```

Outputs: `BucketName`, `CloudFrontDomainName`, `CloudFrontUrl`, `Region`, `DeployUserName`. Create an access key for the `shipdrop-deployer` IAM user, then in the ShipDrop UI create a profile with region, bucket, key pair, and `CloudFrontUrl` as the Public Base URL (leave endpoint blank, force path style unchecked).

The stack creates:

1. Private S3 bucket (`BLOCK_ALL`, S3-managed encryption) with CORS for `GET/PUT/POST/DELETE/HEAD`.
2. CloudFront Function (`viewer-request`) that rewrites directory and extensionless paths to `index.html`.
3. CloudFront distribution using Origin Access Control (OAC), `CACHING_OPTIMIZED`, HTTPS redirect.
4. IAM user `shipdrop-deployer` with least-privilege bucket/object permissions.
5. The CloudFormation outputs listed above.

## Vercel Deployment

`api/index.ts` exports the same Hono app via `hono/vercel` (`GET`, `POST`, `PUT`, `DELETE`, `PATCH`, `OPTIONS`, `HEAD`, and default). `vercel.json` rewrites all routes to `/api/index`. All relative imports keep explicit `.js` extensions for the Node ESM runtime.

Set these in the Vercel project environment (Production): `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, optional `ALLOWED_EMAILS`, optional `BETTER_AUTH_URL`, and optional `RESEND_ALERT_EMAIL`. `VERCEL=1` turns auth on automatically. Do not put secret values in `vercel.json` or the repo.

```bash
vercel deploy
```

## Cloudflare Workers Deployment

`src/worker.ts` exports the Hono app's `fetch` handler and passes `env` through so `c.env` secrets and vars reach the runtime env helper. `wrangler.toml` sets `main = "src/worker.ts"`, `compatibility_date = "2026-01-01"`, and `compatibility_flags = ["nodejs_compat"]`, with `SHIPDROP_REQUIRE_AUTH = "true"` and the default `RESEND_FROM_EMAIL` in `[vars]`.

```bash
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put RESEND_API_KEY
# Optional: npx wrangler secret put ALLOWED_EMAILS
# Optional: npx wrangler secret put RESEND_ALERT_EMAIL
npx wrangler deploy
```

Add `ALLOWED_EMAILS` as a secret or var in the Cloudflare dashboard / `wrangler.toml` as needed. Auth is on because `SHIPDROP_REQUIRE_AUTH = "true"` and `CF_PAGES=1` also enables it.

## Tests and Checks

```bash
bun install
bun test
bun run typecheck

cd infra
npm install
npx tsc --noEmit
npx cdk synth
```

Tests include `test/allowed-emails.test.ts`, `test/email.test.ts` (with an injected mock Resend sender), and `test/auth.test.ts` (production gate, cross-instance stateless OTP using fresh app instances, restricted/revoked `ALLOWED_EMAILS`, malformed config errors, and Resend deploy/delete notifications).
