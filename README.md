# ShipDrop

Self-hosted, zero-auth static site publisher — a **Bun + Hono** clone of ship.page / Netlify Drop that deploys straight to S3 or MinIO. ShipDrop is stateless: credentials and profiles live only in your browser (IndexedDB), and every API request creates a short-lived S3 client from the config you send.

## Features

- **Zero authentication, zero server-side storage** — no accounts, no database, no credentials kept in memory or on disk.
- **Drag & drop publishing** — drop a single `.html` file, a folder (recursive traversal), or a `.zip` archive.
- **Normalization** — single HTML auto-renamed to `index.html`, common root folder stripped, zip extracted server-side with `fflate`, `__MACOSX/` and `.DS_Store` ignored, path traversal rejected.
- **Runtime environment injection** — safely injects `window.__ENV__` into every HTML file (escaped against `</script>` breakouts) and writes `env.js` at the site root.
- **Multi-profile storage settings** — IndexedDB-backed profiles with a 1-click Local MinIO preset, connection test, and JSON import/export.
- **Deployed sites dashboard** — list, open, and delete sites stored under `sites/` in your bucket.
- **Portable Hono app** — runs natively on Bun and on Vercel serverless functions; no Bun-only APIs in `src/app.ts` or `src/lib/*`.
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
├── src/
│   ├── index.ts              # Bun native server entrypoint (PORT env, default 3000)
│   ├── app.ts                # Hono app + API routes + UI route
│   ├── ui.ts                 # Single-page HTML/CSS/JS UI
│   └── lib/
│       ├── types.ts
│       ├── mime.ts
│       ├── normalize.ts
│       ├── env-inject.ts
│       └── s3.ts
├── test/
│   ├── normalize.test.ts
│   ├── env-inject.test.ts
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

MinIO console: http://localhost:9001 (`minioadmin` / `minioadmin`).

## API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/` | ShipDrop web UI |
| `GET` | `/health` | `{ ok: true, service: "shipdrop", timestamp }` |
| `POST` | `/api/test-connection` | JSON `{ config }` → verifies bucket access via `HeadBucket` |
| `POST` | `/api/deploy` | `multipart/form-data`: `config`, `slug?`, `env?`, `paths?`, `files[]` |
| `POST` | `/api/sites` | JSON `{ config }` → list sites under `sites/` newest first |
| `POST` | `/api/sites/:slug/delete` | JSON `{ config }` → delete all objects under `sites/<slug>/` |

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

`api/index.ts` exports the same Hono app via `hono/vercel` (`GET`, `POST`, `PUT`, `DELETE`, `PATCH`, `OPTIONS`, `HEAD`, and default). `vercel.json` rewrites all routes to `/api/index`.

```bash
vercel deploy
```

## Tests and Checks

```bash
bun install
bun test
bunx tsc --noEmit

cd infra
npm install
npx tsc --noEmit
npx cdk synth
```
