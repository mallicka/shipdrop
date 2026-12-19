# ShipDrop — Self-Hosted ship.page / Netlify Drop Clone

Build a complete, production-quality **Bun + Hono** (TypeScript) static site publishing server with zero authentication and zero server-side credential/data storage.

## Core Architecture & Requirements

### 1. Stack & Portability
- **Runtime**: Bun + Hono (TypeScript), native Bun server entrypoint in `src/index.ts`, portable Hono app in `src/app.ts`.
- **No Bun-only APIs in `src/app.ts` or `src/lib/*`**: use Web Standards (`Request`, `Response`, `FormData`, `File`, `Uint8Array`), `fflate` for zip extraction, and `@aws-sdk/client-s3`. This ensures the exact same Hono app runs natively on Bun AND deploys cleanly to Vercel serverless functions via `api/index.ts`.
- **No authentication**.
- **Zero server-side data or credential storage**: Do NOT write credentials, buckets, or site databases to disk or keep them in server memory. Every API request passes the user's storage config from the browser and creates a stateless per-request `S3Client`.

### 2. Project Structure
```
/workspace/shipdrop/
├── package.json
├── tsconfig.json
├── vercel.json
├── Dockerfile
├── docker-compose.yml
├── README.md
├── api/
│   └── index.ts                 # Vercel entrypoint (hono/vercel handle(app))
├── src/
│   ├── index.ts                 # Bun native server entrypoint (PORT env, default 3000)
│   ├── app.ts                   # Hono app + all API routes + UI route
│   ├── ui.ts                    # Complete polished single-page HTML/CSS/JS UI
│   └── lib/
│       ├── types.ts             # StorageConfig, SiteMetadata, DeployResult, etc.
│       ├── mime.ts              # MIME Content-Type + Cache-Control helpers
│       ├── normalize.ts         # Single .html rename, folder root stripping, .zip extraction, path sanitization
│       ├── env-inject.ts        # Safe HTML window.__ENV__ injection (escapes </script>) + env.js generator
│       └── s3.ts                # Stateless per-request S3Client, testConnection, deploySite, listSites, deleteSite
├── test/
│   ├── normalize.test.ts        # Unit tests for single HTML, folder normalization, zip extraction, path safety
│   ├── env-inject.test.ts       # Unit tests for HTML env injection, XSS/</script> escaping, env.js
│   ├── mock-s3.ts               # In-process S3-compatible HTTP mock server (Bun.serve on port 0)
│   └── api.test.ts              # End-to-end API tests (/health, test-connection, deploy, sites, delete)
└── infra/                       # AWS CDK v2 TypeScript project
    ├── package.json
    ├── tsconfig.json
    ├── cdk.json
    ├── bin/
    │   └── infra.ts
    └── lib/
        └── shipdrop-stack.ts
```

### 3. API Specification (`src/app.ts`)
- `GET /` — Serves the complete ShipDrop web UI (`src/ui.ts`).
- `GET /health` — Returns `200 OK` JSON `{ ok: true, service: "shipdrop", timestamp: ... }`.
- `POST /api/test-connection` — JSON body `{ config: StorageConfig }`. Creates a stateless `S3Client`, runs `HeadBucketCommand` (or `ListObjectsV2Command` with `MaxKeys: 1`), returns `{ ok: true, bucket, endpoint }` or `400/502` with clean error message.
- `POST /api/deploy` — `multipart/form-data` with:
  - `config`: JSON string of `StorageConfig` (`endpoint?`, `region`, `bucket`, `accessKeyId`, `secretAccessKey`, `forcePathStyle?`, `publicBaseUrl?`)
  - `slug?`: optional custom slug (sanitized to `[a-z0-9-]`; if omitted, auto-generate readable slug like `swift-maple-4219`)
  - `env?`: optional JSON string of `Record<string, string>`
  - `files`: one or more uploaded `File` entries (with relative paths passed via `paths` JSON array field or `file.name`). Supports:
    - Single `index.html` or any single `.html` file (auto-renamed to `index.html`)
    - Multiple files from a folder (strips common single root folder prefix; if no `index.html` at root and exactly one `.html` file at root, renames it to `index.html`)
    - Single `.zip` file (extracted server-side with `fflate.unzipSync`, ignoring `__MACOSX/` and `.DS_Store`, applying the same root-stripping and single-`.html` renaming rules)
  - Rejects path traversal (`..`, leading `/`, null bytes).
  - Injects `window.__ENV__` safely into every `.html` file (escaping `<`, `>`, `&`, `\u2028`, `\u2029` so `</script>` cannot break out) AND writes `env.js` (`window.__ENV__ = Object.assign(window.__ENV__ || {}, ...);`) at the site root.
  - Uploads all files to `sites/<slug>/<path>` with accurate `Content-Type` and `Cache-Control` (`no-cache` for `.html`, `.json`, `env.js`; `public, max-age=31536000, immutable` for static assets).
  - Writes `sites/<slug>/_shipdrop.json` metadata manifest: `{ slug, createdAt, fileCount, envKeys, totalBytes, publicUrl }`.
  - Returns `200 OK` JSON `{ ok: true, slug, publicUrl, fileCount, totalBytes, envKeys, createdAt }`.
- `POST /api/sites` — JSON body `{ config: StorageConfig }`. Lists `sites/` prefixes in the bucket (using `ListObjectsV2Command` with `Prefix: "sites/"`), reads each `sites/<slug>/_shipdrop.json` manifest (falling back gracefully if a site lacks a manifest), returns `{ ok: true, sites: SiteMetadata[] }` sorted newest first.
- `POST /api/sites/:slug/delete` — JSON body `{ config: StorageConfig }`. Lists and deletes all objects under `sites/<slug>/` (in batches via `DeleteObjectsCommand` or `DeleteObjectCommand`), returns `{ ok: true, slug, deletedCount }`.

### 4. Public URL Calculation
- If `config.publicBaseUrl` is non-empty: `${publicBaseUrl.replace(/\/+$/, "")}/sites/${slug}/`
- Else if `config.endpoint` is non-empty and `config.forcePathStyle !== false`: `${endpoint.replace(/\/+$/, "")}/${bucket}/sites/${slug}/`
- Else: `https://${bucket}.s3.${region}.amazonaws.com/sites/${slug}/`

### 5. Frontend UI (`src/ui.ts`)
Build a clean, modern, dark-themed developer UI (no external build step required, inline CSS + vanilla ES module JS):
- **IndexedDB Storage Settings** (`shipdrop-db`, store `profiles`):
  - Create, edit, switch, and delete multiple storage profiles (e.g. "Local MinIO", "AWS S3 + CloudFront").
  - Fields: Profile Name, Endpoint URL (optional for AWS), Region, Bucket Name, Access Key ID, Secret Access Key, Force Path Style checkbox, Public Base URL / CloudFront URL (optional).
  - **1-Click "Local MinIO" Preset** button filling `http://localhost:9000`, `us-east-1`, `shipdrop`, `minioadmin`, `minioadmin`, `forcePathStyle: true`, `publicBaseUrl: http://localhost:9000/shipdrop`.
  - **"Test Connection"** button calling `POST /api/test-connection` with clear status feedback.
  - **Export Settings (JSON)** button downloading all IndexedDB profiles as `shipdrop-profiles.json`.
  - **Import Settings (JSON)** file input loading profiles from a `.json` file back into IndexedDB.
- **Drag-and-Drop Publishing Zone**:
  - Supports dragging & dropping a single `.html` file, a folder (recursive traversal using `DataTransferItem.webkitGetAsEntry()`), or a `.zip` archive.
  - Buttons for "Select Files / .zip" and "Select Folder" (`<input type="file" webkitdirectory multiple>`).
  - Shows staged file count, total size, and preview list before/during deploy.
  - Optional custom slug input (with placeholder showing auto-generated behavior).
  - **Environment Variables panel**: add/remove `KEY=VALUE` rows AND a "Paste .env" textarea/importer that parses `KEY=VALUE` lines (ignoring comments and blank lines).
  - **Deploy** button with progress/loading state, displaying the live public URL with Copy & Open links on success.
- **Deployed Sites List**:
  - Refreshable list of sites from the currently selected S3/MinIO profile (`POST /api/sites`), showing slug, file count, size, env keys, timestamp, Open URL link, and Delete button (`POST /api/sites/:slug/delete`).

### 6. Local MinIO & Docker
- `Dockerfile`: `FROM oven/bun:1`, installs dependencies, copies source, exposes `3000`, runs `bun run src/index.ts`.
- `docker-compose.yml`:
  - `minio`: `minio/minio:latest`, `server /data --console-address ":9001"`, ports `9000:9000` and `9001:9001`, persistent volume `minio_data:/data`, `MINIO_ROOT_USER=minioadmin`, `MINIO_ROOT_PASSWORD=minioadmin`.
  - `minio-init`: `minio/mc:latest`, depends on `minio`, waits until MinIO is ready, creates `shipdrop` bucket (`mc mb --ignore-existing`), sets public read download policy (`mc anonymous set download local/shipdrop`).
  - `shipdrop`: builds `.`, port `3000:3000`, depends on `minio-init`.

### 7. AWS CDK v2 (`infra/`)
- TypeScript AWS CDK v2 app (`aws-cdk-lib`, `constructs`, `aws-cdk`, `tsx` or `ts-node`).
- `ShipDropStack` creates:
  1. Private S3 bucket (`BlockPublicAccess.BLOCK_ALL`, `BucketEncryption.S3_MANAGED`) with CORS rules allowing `GET`, `PUT`, `POST`, `DELETE`, `HEAD` from `*` with `allowedHeaders: ['*']`.
  2. CloudFront Function (`viewer-request`) rewriting `/sites/<slug>` and `/sites/<slug>/` (and any directory path without a file extension or ending in `/`) to append `/index.html` / `index.html`.
  3. CloudFront Distribution using Origin Access Control (OAC) via `origins.S3BucketOrigin.withOriginAccessControl(bucket)`, `CachePolicy.CACHING_OPTIMIZED`, `ViewerProtocolPolicy.REDIRECT_TO_HTTPS`, attaching the `viewer-request` CloudFront Function.
  4. Scoped IAM user `shipdrop-deployer` with least-privilege policy granting `s3:ListBucket` on `bucket.bucketArn` and `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` on `${bucket.bucketArn}/*`.
  5. `CfnOutput`s: `BucketName`, `CloudFrontDomainName`, `CloudFrontUrl`, `Region`, `DeployUserName`.

### 8. Vercel Deployment Readiness
- `api/index.ts`: exports Hono app for Vercel via `hono/vercel` (`export const GET = handle(app)`, `POST`, `PUT`, `DELETE`, `PATCH`, `OPTIONS`, `HEAD`, plus `export default handle(app)` or standard Vercel Hono handler — verify TypeScript compiles cleanly!).
- `vercel.json`: rewrites all routes to `/api/index`.

### 9. Verification Requirements
After implementing everything:
1. Run `bun install` in `/workspace/shipdrop`.
2. Run `bun test` and ensure ALL unit & end-to-end tests pass (100% green).
3. Run `bunx tsc --noEmit` in `/workspace/shipdrop` and ensure zero TypeScript errors.
4. Run `npm install` and `npx tsc --noEmit` and `npx cdk synth` in `/workspace/shipdrop/infra` and ensure clean synthesis with zero errors.
