import { unzipSync } from 'fflate';
import { encryptGitHubSecret } from './sealed-box.js';
import type { StorageConfig } from './types.js';

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export class GithubApiError extends Error {
  status: number;
  workflowFile: boolean;

  constructor(message: string, status: number, options: { workflowFile?: boolean } = {}) {
    super(message);
    this.name = 'GithubApiError';
    this.status = status;
    this.workflowFile = Boolean(options.workflowFile);
  }
}

export function isWorkflowPermissionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (
    /resource not accessible by integration|refusing to allow.*workflow|workflow.*scope|not have permission/i.test(
      message
    )
  ) {
    return true;
  }
  if (error instanceof GithubApiError) {
    if (error.status === 403) return true;
    if (error.status === 404 && error.workflowFile) return true;
  }
  return false;
}

export function buildGitHubNewWorkflowUrl(input: {
  owner: string;
  repo: string;
  branch: string;
  workflowYaml: string;
  commitMessage?: string;
}): string {
  return `https://github.com/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/new/${encodeURIComponent(input.branch)}?filename=${encodeURIComponent('.github/workflows/shipdrop.yml')}&value=${encodeURIComponent(input.workflowYaml)}&message=${encodeURIComponent(input.commitMessage || 'chore: add ShipDrop deploy workflow')}`;
}

export async function checkWorkflowExists(
  accessToken: string,
  owner: string,
  repo: string,
  branch?: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<{ exists: true; sha: string; htmlUrl: string } | { exists: false }> {
  const refQuery = branch ? `?ref=${encodeURIComponent(branch)}` : '';
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/.github/workflows/shipdrop.yml${refQuery}`,
    { headers: ghHeaders(accessToken) }
  );
  if (res.status === 404) return { exists: false };
  if (!res.ok) {
    throw new GithubApiError(
      `GitHub workflow status fetch failed: ${await readError(res)}`,
      res.status,
      { workflowFile: true }
    );
  }
  let sha = '';
  let htmlUrl = '';
  try {
    const data = (await res.json()) as { sha?: string; html_url?: string };
    if (typeof data.sha === 'string') sha = data.sha;
    if (typeof data.html_url === 'string') htmlUrl = data.html_url;
  } catch {
    // Metadata is best-effort.
  }
  return { exists: true, sha, htmlUrl };
}

/* ---------- Safe base64 helpers (Web standards only) ---------- */

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  return base64ToBytes(padded);
}

function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function base64ToUtf8(value: string): string {
  return new TextDecoder().decode(base64ToBytes(value));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/* ---------- Stateless GitHub OAuth session cookie ---------- */

export interface GithubUser {
  login: string;
  name: string;
  avatarUrl: string;
}

export interface GithubSessionPayload {
  accessToken: string;
  user: GithubUser;
}

const GH_SESSION_AAD = 'shipdrop-gh-session-v1';

async function importSessionKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`shipdrop-gh-session-key:${secret}`)
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function sealGithubSession(
  secret: string,
  payload: GithubSessionPayload
): Promise<string> {
  const key = await importSessionKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(GH_SESSION_AAD);
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(new TextEncoder().encode(JSON.stringify(payload)))
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ciphertext))}`;
}

export async function readGithubSession(
  secret: string,
  token: string | undefined | null
): Promise<GithubSessionPayload | null> {
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') return null;
    const iv = base64UrlToBytes(parts[1]);
    const ciphertext = base64UrlToBytes(parts[2]);
    if (iv.length !== 12 || ciphertext.length === 0) return null;
    const key = await importSessionKey(secret);
    const aad = new TextEncoder().encode(GH_SESSION_AAD);
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
      },
      key,
      toArrayBuffer(ciphertext)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as Partial<GithubSessionPayload>;
    if (
      !parsed ||
      typeof parsed.accessToken !== 'string' ||
      !parsed.accessToken ||
      !parsed.user ||
      typeof parsed.user.login !== 'string'
    ) {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      user: {
        login: parsed.user.login,
        name: typeof parsed.user.name === 'string' ? parsed.user.name : parsed.user.login,
        avatarUrl: typeof parsed.user.avatarUrl === 'string' ? parsed.user.avatarUrl : '',
      },
    };
  } catch {
    return null;
  }
}

/* ---------- Framework auto-detection ---------- */

export type FrameworkId =
  | 'nextjs'
  | 'astro'
  | 'sveltekit'
  | 'nuxt'
  | 'cra'
  | 'vite'
  | 'static';

export type PackageManagerId = 'bun' | 'pnpm' | 'yarn' | 'npm';

export interface FrameworkDetection {
  framework: FrameworkId;
  label: string;
  packageManager: PackageManagerId;
  installCommand: string;
  buildCommand: string;
  outputDir: string;
  notes: string[];
}

export function detectPackageManager(rootFiles: string[]): PackageManagerId {
  const names = new Set(
    rootFiles.map((file) => file.replace(/\\/g, '/').split('/').pop() || file)
  );
  if (names.has('bun.lock') || names.has('bun.lockb')) return 'bun';
  if (names.has('pnpm-lock.yaml')) return 'pnpm';
  if (names.has('yarn.lock')) return 'yarn';
  return 'npm';
}

function dependencyNames(
  pkgJson: Record<string, unknown> | null
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!pkgJson || typeof pkgJson !== 'object') return result;
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const section = pkgJson[field];
    if (section && typeof section === 'object' && !Array.isArray(section)) {
      for (const [name, version] of Object.entries(section as Record<string, unknown>)) {
        result[name] = typeof version === 'string' ? version : String(version);
      }
    }
  }
  return result;
}

function rootFileNames(rootFiles: string[]): string[] {
  return rootFiles.map((file) => (file.replace(/\\/g, '/').split('/').pop() || file).toLowerCase());
}

export function detectFramework(
  pkgJson: Record<string, unknown> | null,
  rootFiles: string[]
): FrameworkDetection {
  const files = rootFileNames(rootFiles);
  const deps = dependencyNames(pkgJson);
  const hasDep = (name: string) => Object.prototype.hasOwnProperty.call(deps, name);
  const hasFile = (prefix: string) => files.some((f) => f.startsWith(prefix));
  const packageManager = detectPackageManager(rootFiles);
  const installCommand = `${packageManager} install`;
  const buildCommand =
    packageManager === 'npm' ? 'npm run build' : `${packageManager} run build`;

  if (hasDep('next') || hasFile('next.config')) {
    return {
      framework: 'nextjs',
      label: 'Next.js (Static Export)',
      packageManager,
      installCommand,
      buildCommand,
      outputDir: 'out',
      notes: [
        'Set output: "export" in next.config.js so the static site is written to out/.',
        'Disable server-only features such as API routes and dynamic ISR.',
      ],
    };
  }
  if (hasDep('astro') || hasFile('astro.config')) {
    return {
      framework: 'astro',
      label: 'Astro',
      packageManager,
      installCommand,
      buildCommand,
      outputDir: 'dist',
      notes: ['Astro writes the static build to dist/ by default.'],
    };
  }
  if (hasDep('@sveltejs/kit') || hasFile('svelte.config')) {
    return {
      framework: 'sveltekit',
      label: 'SvelteKit',
      packageManager,
      installCommand,
      buildCommand,
      outputDir: 'build',
      notes: ['Use adapter-static so SvelteKit writes the static build to build/.'],
    };
  }
  if (hasDep('nuxt') || hasFile('nuxt.config')) {
    return {
      framework: 'nuxt',
      label: 'Nuxt (Static)',
      packageManager,
      installCommand,
      buildCommand:
        packageManager === 'npm' ? 'npx nuxt generate' : `${packageManager} run generate`,
      outputDir: '.output/public',
      notes: ['Nuxt static generation writes public files to .output/public.'],
    };
  }
  if (hasDep('react-scripts')) {
    return {
      framework: 'cra',
      label: 'Create React App',
      packageManager,
      installCommand,
      buildCommand,
      outputDir: 'build',
      notes: ['Create React App writes the production build to build/.'],
    };
  }
  if (hasDep('vite') || hasFile('vite.config')) {
    return {
      framework: 'vite',
      label: 'Vite',
      packageManager,
      installCommand,
      buildCommand,
      outputDir: 'dist',
      notes: ['Vite writes the production build to dist/ by default.'],
    };
  }
  return {
    framework: 'static',
    label: 'Static HTML',
    packageManager,
    installCommand: '',
    buildCommand: '',
    outputDir: '.',
    notes: ['No framework detected. Files are deployed directly from the repository root.'],
  };
}

/* ---------- GitHub Actions workflow generator ---------- */

export interface WorkflowOptions {
  slug: string;
  branch: string;
  installCommand: string;
  buildCommand: string;
  outputDir: string;
  enablePreviews: boolean;
  shipdropUrl?: string;
  envVarKeys?: string[];
}

export interface RequiredSecret {
  name: string;
  description: string;
}

export interface GeneratedWorkflow {
  path: string;
  yaml: string;
  requiredSecrets: RequiredSecret[];
}

function yamlQuote(value: string): string {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function generateShipDropWorkflow(opts: WorkflowOptions): GeneratedWorkflow {
  const slug = opts.slug;
  const branch = opts.branch || 'main';
  const installCommand = opts.installCommand || '';
  const buildCommand = opts.buildCommand || '';
  const outputDir = opts.outputDir || '.';
  const enablePreviews = Boolean(opts.enablePreviews);
  const shipdropUrl = (opts.shipdropUrl || 'https://shipdrop.cliniqx.ai').replace(/\/+$/, '');
  const needsBun = /\bbun\b/.test(installCommand) || /\bbun\b/.test(buildCommand);
  const nodeVersion = needsBun ? '22' : '22';
  const envVarKeys = Array.from(
    new Set(
      (opts.envVarKeys ?? [])
        .map((key) => String(key).trim())
        .filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    )
  ).sort();

  const lines: string[] = [];
  lines.push('name: ShipDrop Deploy');
  lines.push('on:');
  lines.push('  push:');
  lines.push('    branches:');
  lines.push(`      - ${yamlQuote(branch)}`);
  lines.push('  workflow_dispatch:');
  if (enablePreviews) lines.push('  pull_request:');
  lines.push('permissions:');
  lines.push('  contents: read');
  lines.push('  pull-requests: write');
  lines.push('jobs:');
  lines.push('  deploy:');
  lines.push('    runs-on: ubuntu-latest');
  lines.push('    steps:');
  lines.push('      - name: Checkout');
  lines.push('        uses: actions/checkout@v7');
  lines.push('      - name: Setup Node.js');
  lines.push('        uses: actions/setup-node@v7');
  lines.push('        with:');
  lines.push(`          node-version: ${yamlQuote(nodeVersion)}`);
  if (needsBun) {
    lines.push('      - name: Setup Bun');
    lines.push('        uses: oven-sh/setup-bun@v2');
    lines.push('        with:');
    lines.push("          bun-version: latest");
  }
  if (installCommand.trim()) {
    lines.push('      - name: Install dependencies');
    lines.push(`        run: ${yamlQuote(installCommand)}`);
  }
  if (buildCommand.trim()) {
    lines.push('      - name: Build');
    if (envVarKeys.length > 0) {
      lines.push('        env:');
      for (const key of envVarKeys) {
        lines.push(`          ${key}: \${{ vars.${key} }}`);
      }
    }
    lines.push(`        run: ${yamlQuote(buildCommand)}`);
  }
  const checksumEnv = [
    'AWS_ACCESS_KEY_ID: ${{ secrets.SHIPDROP_S3_ACCESS_KEY_ID }}',
    'AWS_SECRET_ACCESS_KEY: ${{ secrets.SHIPDROP_S3_SECRET_ACCESS_KEY }}',
    'AWS_DEFAULT_REGION: ${{ secrets.SHIPDROP_S3_REGION }}',
    'AWS_REQUEST_CHECKSUM_CALCULATION: when_required',
    'AWS_RESPONSE_CHECKSUM_VALIDATION: when_required',
    'SHIPDROP_S3_ENDPOINT: ${{ secrets.SHIPDROP_S3_ENDPOINT }}',
    'SHIPDROP_S3_BUCKET: ${{ secrets.SHIPDROP_S3_BUCKET }}',
  ];
  const endpointPreamble = [
    '          ENDPOINT_ARGS=()',
    '          if [ -n "${SHIPDROP_S3_ENDPOINT:-}" ]; then ENDPOINT_ARGS=(--endpoint-url "$SHIPDROP_S3_ENDPOINT"); fi',
    '          if [ -z "${AWS_DEFAULT_REGION:-}" ] || [ "${AWS_DEFAULT_REGION:-}" = "auto" ]; then export AWS_DEFAULT_REGION=auto; fi',
  ];
  lines.push('      - name: Deploy version and live site');
  lines.push("        if: github.event_name == 'push' || github.event_name == 'workflow_dispatch'");
  lines.push('        env:');
  for (const envLine of checksumEnv) lines.push(`          ${envLine}`);
  lines.push('        run: |');
  for (const preLine of endpointPreamble) lines.push(preLine);
  lines.push(`          aws s3 sync ${yamlQuote(outputDir)} "s3://$SHIPDROP_S3_BUCKET/sites/${slug}/versions/v-\${{ github.run_number }}-\${{ github.sha }}/" "\${ENDPOINT_ARGS[@]}"`);
  lines.push(`          aws s3 sync ${yamlQuote(outputDir)} "s3://$SHIPDROP_S3_BUCKET/sites/${slug}/" --delete --exclude "versions/*" --exclude "previews/*" --exclude "_shipdrop.json" "\${ENDPOINT_ARGS[@]}"`);
  if (enablePreviews) {
    lines.push('      - name: Deploy preview');
    lines.push("        if: github.event_name == 'pull_request'");
    lines.push('        env:');
    for (const envLine of checksumEnv) lines.push(`          ${envLine}`);
    lines.push('        run: |');
    for (const preLine of endpointPreamble) lines.push(preLine);
    lines.push(`          aws s3 sync ${yamlQuote(outputDir)} "s3://$SHIPDROP_S3_BUCKET/sites/${slug}/previews/pr-\${{ github.event.pull_request.number }}/" "\${ENDPOINT_ARGS[@]}"`);
    lines.push('      - name: Comment preview URL on pull request');
    lines.push("        if: github.event_name == 'pull_request'");
    lines.push('        uses: actions/github-script@v9');
    lines.push('        with:');
    lines.push('          script: |');
    lines.push(`            const url = \`${shipdropUrl}/sites/${slug}/previews/pr-\${{ github.event.pull_request.number }}/\`;`);
    lines.push("            const marker = '<!-- shipdrop-preview -->';");
    lines.push('            const body = `${marker}\\n🚀 **ShipDrop preview:** ${url}`;');
    lines.push('            const { data: comments } = await github.rest.issues.listComments({');
    lines.push('              owner: context.repo.owner,');
    lines.push('              repo: context.repo.repo,');
    lines.push('              issue_number: context.issue.number,');
    lines.push('            });');
    lines.push('            const existing = comments.find((c) => c.body && c.body.includes(marker));');
    lines.push('            if (existing) {');
    lines.push('              await github.rest.issues.updateComment({');
    lines.push('                owner: context.repo.owner,');
    lines.push('                repo: context.repo.repo,');
    lines.push('                comment_id: existing.id,');
    lines.push('                body,');
    lines.push('              });');
    lines.push('            } else {');
    lines.push('              await github.rest.issues.createComment({');
    lines.push('                owner: context.repo.owner,');
    lines.push('                repo: context.repo.repo,');
    lines.push('                issue_number: context.issue.number,');
    lines.push('                body,');
    lines.push('              });');
    lines.push('            }');
  }

  const requiredSecrets: RequiredSecret[] = [
    {
      name: 'SHIPDROP_S3_ENDPOINT',
      description: 'S3-compatible endpoint URL (for example https://<account>.r2.cloudflarestorage.com or https://s3.amazonaws.com).',
    },
    {
      name: 'SHIPDROP_S3_BUCKET',
      description: 'Bucket name that stores ShipDrop sites.',
    },
    {
      name: 'SHIPDROP_S3_REGION',
      description: 'Bucket region (for example auto for R2 or us-east-1 for AWS).',
    },
    {
      name: 'SHIPDROP_S3_ACCESS_KEY_ID',
      description: 'S3 access key ID with read/write/delete access to the bucket.',
    },
    {
      name: 'SHIPDROP_S3_SECRET_ACCESS_KEY',
      description: 'S3 secret access key paired with the access key ID.',
    },
  ];

  return {
    path: '.github/workflows/shipdrop.yml',
    yaml: lines.join('\n') + '\n',
    requiredSecrets,
  };
}

/* ---------- GitHub API operations (injectable fetch) ---------- */

function ghHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    'user-agent': 'ShipDrop',
    ...extra,
  };
}

async function readError(res: Response): Promise<string> {
  try {
    const text = await res.text();
    try {
      const data = JSON.parse(text) as { message?: string };
      if (data.message) return data.message;
    } catch {
      // Not JSON.
    }
    return text.slice(0, 300) || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function exchangeGithubCode(input: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  fetchImpl?: FetchLike;
}): Promise<string> {
  const fetchImpl = input.fetchImpl ?? (fetch as unknown as FetchLike);
  const res = await fetchImpl('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': 'ShipDrop',
    },
    body: JSON.stringify({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
    }),
  });
  const text = await res.text();
  let data: { access_token?: string; error?: string; error_description?: string };
  try {
    data = JSON.parse(text);
  } catch {
    try {
      const params = new URLSearchParams(text);
      data = {
        access_token: params.get('access_token') ?? undefined,
        error: params.get('error') ?? undefined,
        error_description: params.get('error_description') ?? undefined,
      };
    } catch {
      data = {};
    }
  }
  if (!res.ok || !data.access_token) {
    throw new Error(
      data.error_description || data.error || `GitHub token exchange failed (HTTP ${res.status})`
    );
  }
  return data.access_token;
}

export async function fetchGithubUser(
  accessToken: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<GithubUser> {
  const res = await fetchImpl('https://api.github.com/user', {
    headers: ghHeaders(accessToken),
  });
  if (!res.ok) throw new Error(`GitHub user fetch failed: ${await readError(res)}`);
  const data = (await res.json()) as {
    login?: string;
    name?: string | null;
    avatar_url?: string;
  };
  if (!data.login) throw new Error('GitHub user response did not include a login');
  return {
    login: data.login,
    name: data.name || data.login,
    avatarUrl: data.avatar_url || '',
  };
}

export interface GithubRepoSummary {
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
  updatedAt: string;
  htmlUrl: string;
  language: string | null;
  description: string | null;
}

export async function listGithubRepos(
  accessToken: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<GithubRepoSummary[]> {
  const res = await fetchImpl(
    'https://api.github.com/user/repos?sort=updated&per_page=100',
    { headers: ghHeaders(accessToken) }
  );
  if (!res.ok) throw new Error(`GitHub repos fetch failed: ${await readError(res)}`);
  const data = (await res.json()) as Array<Record<string, unknown>>;
  if (!Array.isArray(data)) return [];
  return data.map((repo) => {
    const ownerObj = (repo.owner ?? {}) as Record<string, unknown>;
    const owner = typeof ownerObj.login === 'string' ? ownerObj.login : '';
    const name = typeof repo.name === 'string' ? repo.name : '';
    return {
      fullName:
        typeof repo.full_name === 'string' ? repo.full_name : `${owner}/${name}`,
      owner,
      name,
      defaultBranch:
        typeof repo.default_branch === 'string' ? repo.default_branch : 'main',
      private: Boolean(repo.private),
      updatedAt: typeof repo.updated_at === 'string' ? repo.updated_at : '',
      htmlUrl: typeof repo.html_url === 'string' ? repo.html_url : '',
      language: typeof repo.language === 'string' ? repo.language : null,
      description: typeof repo.description === 'string' ? repo.description : null,
    };
  });
}

export interface GithubConnectionTestResult {
  ok: boolean;
  connected: boolean;
  user?: GithubUser;
  scopes?: string[];
  rateLimit?: { remaining: number | null; limit: number | null };
  latencyMs: number;
  repoAccessOk: boolean;
  message: string;
  error?: string;
}

function parseGithubScopes(header: string | null): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((scope) => scope.trim())
    .filter(Boolean);
}

function parseHeaderNumber(header: string | null): number | null {
  if (header === null || header.trim() === '') return null;
  const value = Number(header);
  return Number.isFinite(value) ? value : null;
}

/**
 * Live GitHub connection test: verifies the token with GET /user and checks
 * repository access with GET /user/repos?per_page=1.
 */
export async function testGithubConnection(
  accessToken: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<GithubConnectionTestResult> {
  const startedAt = Date.now();
  let userRes: Response;
  try {
    userRes = await fetchImpl('https://api.github.com/user', {
      headers: ghHeaders(accessToken),
    });
  } catch (error) {
    return {
      ok: false,
      connected: false,
      latencyMs: Date.now() - startedAt,
      repoAccessOk: false,
      error: `Could not reach GitHub (${error instanceof Error ? error.message : String(error)}). Check the server network connection and try again.`,
      message: 'Connection test failed.',
    };
  }

  const scopes = parseGithubScopes(userRes.headers.get('x-oauth-scopes'));
  const rateLimit = {
    remaining: parseHeaderNumber(userRes.headers.get('x-ratelimit-remaining')),
    limit: parseHeaderNumber(userRes.headers.get('x-ratelimit-limit')),
  };

  if (!userRes.ok) {
    const detail = await readError(userRes);
    const error =
      userRes.status === 401
        ? `GitHub token expired or was revoked (${detail}). Disconnect and connect GitHub again.`
        : `GitHub connection check failed: ${detail}`;
    return {
      ok: false,
      connected: false,
      scopes,
      rateLimit,
      latencyMs: Date.now() - startedAt,
      repoAccessOk: false,
      error,
      message: 'Connection test failed.',
    };
  }

  let user: GithubUser;
  try {
    const data = (await userRes.json()) as {
      login?: string;
      name?: string | null;
      avatar_url?: string;
    };
    if (!data.login) {
      return {
        ok: false,
        connected: false,
        scopes,
        rateLimit,
        latencyMs: Date.now() - startedAt,
        repoAccessOk: false,
        error: 'GitHub user response did not include a login. Reconnect GitHub.',
        message: 'Connection test failed.',
      };
    }
    user = {
      login: data.login,
      name: data.name || data.login,
      avatarUrl: data.avatar_url || '',
    };
  } catch {
    return {
      ok: false,
      connected: false,
      scopes,
      rateLimit,
      latencyMs: Date.now() - startedAt,
      repoAccessOk: false,
      error: 'GitHub returned an unreadable user response. Try the connection test again.',
      message: 'Connection test failed.',
    };
  }

  let repoAccessOk = false;
  let repoError: string | undefined;
  try {
    const repoRes = await fetchImpl('https://api.github.com/user/repos?per_page=1', {
      headers: ghHeaders(accessToken),
    });
    repoAccessOk = repoRes.ok;
    if (!repoRes.ok) {
      repoError = `Repository access failed: ${await readError(repoRes)}`;
    }
  } catch (error) {
    repoAccessOk = false;
    repoError = `Repository access check failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  const latencyMs = Date.now() - startedAt;
  if (!repoAccessOk) {
    return {
      ok: false,
      connected: true,
      user,
      scopes,
      rateLimit,
      latencyMs,
      repoAccessOk: false,
      error: repoError || 'Repository access failed. Check the token repo scope.',
      message: 'GitHub user verified, but repository access failed.',
    };
  }

  return {
    ok: true,
    connected: true,
    user,
    scopes,
    rateLimit,
    latencyMs,
    repoAccessOk: true,
    message: `Connected as @${user.login}. Repository access is OK.`,
  };
}

export async function detectGithubRepo(
  accessToken: string,
  owner: string,
  repo: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  branch?: string
): Promise<FrameworkDetection> {
  const refQuery = branch ? `?ref=${encodeURIComponent(branch)}` : '';
  const rootRes = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${refQuery}`,
    { headers: ghHeaders(accessToken) }
  );
  if (!rootRes.ok) {
    throw new Error(`GitHub contents fetch failed: ${await readError(rootRes)}`);
  }
  const rootData = (await rootRes.json()) as Array<{ name?: string }> | { name?: string };
  const rootFiles = Array.isArray(rootData)
    ? rootData.map((item) => String(item.name ?? '')).filter(Boolean)
    : [];

  let pkgJson: Record<string, unknown> | null = null;
  if (rootFiles.includes('package.json')) {
    const pkgQuery = branch ? `?ref=${encodeURIComponent(branch)}` : '';
    const pkgRes = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/package.json${pkgQuery}`,
      { headers: ghHeaders(accessToken) }
    );
    if (pkgRes.ok) {
      try {
        const pkgData = (await pkgRes.json()) as {
          content?: string;
          encoding?: string;
        };
        if (typeof pkgData.content === 'string') {
          const text =
            pkgData.encoding === 'base64'
              ? base64ToUtf8(pkgData.content)
              : pkgData.content;
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            pkgJson = parsed as Record<string, unknown>;
          }
        }
      } catch {
        pkgJson = null;
      }
    }
  }
  return detectFramework(pkgJson, rootFiles);
}

async function getDefaultBranch(
  accessToken: string,
  owner: string,
  repo: string,
  fetchImpl: FetchLike
): Promise<string> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers: ghHeaders(accessToken) }
  );
  if (!res.ok) return 'main';
  try {
    const data = (await res.json()) as { default_branch?: string };
    return data.default_branch || 'main';
  } catch {
    return 'main';
  }
}

export async function commitWorkflowFile(input: {
  accessToken: string;
  owner: string;
  repo: string;
  branch?: string;
  yaml: string;
  message?: string;
  fetchImpl?: FetchLike;
}): Promise<{ ok: true; path: string; sha: string | null; updated: boolean; branch: string }> {
  const fetchImpl = input.fetchImpl ?? (fetch as unknown as FetchLike);
  const branch = input.branch || (await getDefaultBranch(input.accessToken, input.owner, input.repo, fetchImpl));
  const path = '.github/workflows/shipdrop.yml';
  const base = `https://api.github.com/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/contents/${path}`;

  let existingSha: string | undefined;
  const existingRes = await fetchImpl(`${base}?ref=${encodeURIComponent(branch)}`, {
    headers: ghHeaders(input.accessToken),
  });
  if (existingRes.ok) {
    try {
      const existing = (await existingRes.json()) as { sha?: string };
      if (existing.sha) existingSha = existing.sha;
    } catch {
      // Ignore malformed existing file metadata.
    }
  }

  const body: Record<string, unknown> = {
    message: input.message || 'Add ShipDrop deploy workflow',
    content: utf8ToBase64(input.yaml),
    branch,
  };
  if (existingSha) body.sha = existingSha;

  const res = await fetchImpl(base, {
    method: 'PUT',
    headers: ghHeaders(input.accessToken, { 'content-type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new GithubApiError(
      `GitHub workflow commit failed: ${await readError(res)}`,
      res.status,
      { workflowFile: true }
    );
  }
  let sha: string | null = existingSha ?? null;
  try {
    const data = (await res.json()) as { content?: { sha?: string } };
    if (data.content?.sha) sha = data.content.sha;
  } catch {
    // Response body is optional.
  }
  return { ok: true, path, sha, updated: Boolean(existingSha), branch };
}

export async function dispatchGithubWorkflow(input: {
  accessToken: string;
  owner: string;
  repo: string;
  branch?: string;
  fetchImpl?: FetchLike;
}): Promise<{ ok: true; ref: string; workflow: string }> {
  const fetchImpl = input.fetchImpl ?? (fetch as unknown as FetchLike);
  const ref = input.branch || (await getDefaultBranch(input.accessToken, input.owner, input.repo, fetchImpl));
  const workflow = 'shipdrop.yml';
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/actions/workflows/${workflow}/dispatches`,
    {
      method: 'POST',
      headers: ghHeaders(input.accessToken, { 'content-type': 'application/json' }),
      body: JSON.stringify({ ref }),
    }
  );
  if (!res.ok && res.status !== 204) {
    throw new Error(`GitHub workflow dispatch failed: ${await readError(res)}`);
  }
  return { ok: true, ref, workflow };
}

export type SyncGitHubVariablesResult =
  | { ok: true; synced: string[]; created: string[]; updated: string[] }
  | {
      ok: false;
      needsManualSync: true;
      reason: string;
      githubVariablesUrl: string;
    };

/**
 * Sync environment variables to GitHub Actions Repository Variables.
 * Creates missing variables and updates existing ones via the REST API.
 */
export async function syncGitHubRepoVariables(
  token: string,
  owner: string,
  repo: string,
  envVars: Record<string, string>,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<SyncGitHubVariablesResult> {
  const githubVariablesUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/settings/variables/actions`;
  const repoBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/variables`;
  const manual = (reason: string): SyncGitHubVariablesResult => ({
    ok: false,
    needsManualSync: true,
    reason,
    githubVariablesUrl,
  });

  const existing = new Set<string>();
  let page = 1;
  for (;;) {
    const listRes = await fetchImpl(`${repoBase}?per_page=100&page=${page}`, {
      headers: ghHeaders(token),
    });
    if (!listRes.ok) {
      const detail = await readError(listRes);
      if (listRes.status === 403 || isWorkflowPermissionError(`HTTP ${listRes.status}: ${detail}`)) {
        return manual(detail);
      }
      throw new GithubApiError(`GitHub variables list failed: ${detail}`, listRes.status);
    }
    let data: { total_count?: number; variables?: Array<{ name?: string }> } = {};
    try {
      data = (await listRes.json()) as typeof data;
    } catch {
      data = {};
    }
    const variables = Array.isArray(data.variables) ? data.variables : [];
    for (const variable of variables) {
      if (typeof variable.name === 'string') existing.add(variable.name);
    }
    const total = typeof data.total_count === 'number' ? data.total_count : variables.length;
    if (variables.length === 0 || existingCountTotal(existing, total) || variables.length < 100) break;
    page += 1;
  }

  const created: string[] = [];
  const updated: string[] = [];
  for (const name of Object.keys(envVars).sort()) {
    const value = String(envVars[name]);
    const isUpdate = existing.has(name);
    const res = isUpdate
      ? await fetchImpl(`${repoBase}/${encodeURIComponent(name)}`, {
          method: 'PATCH',
          headers: ghHeaders(token, { 'content-type': 'application/json' }),
          body: JSON.stringify({ name, value }),
        })
      : await fetchImpl(repoBase, {
          method: 'POST',
          headers: ghHeaders(token, { 'content-type': 'application/json' }),
          body: JSON.stringify({ name, value }),
        });
    if (!res.ok) {
      const detail = await readError(res);
      if (res.status === 403 || isWorkflowPermissionError(`HTTP ${res.status}: ${detail}`)) {
        return manual(detail);
      }
      throw new GithubApiError(
        `GitHub variable ${isUpdate ? 'update' : 'create'} failed for ${name}: ${detail}`,
        res.status
      );
    }
    if (isUpdate) updated.push(name);
    else created.push(name);
  }

  return { ok: true, synced: [...created, ...updated].sort(), created, updated };
}

function existingCountTotal(existing: Set<string>, total: number): boolean {
  return existing.size >= total;
}

export function buildStorageSecretsMap(
  config: StorageConfig
): Record<string, string> {
  const secrets: Record<string, string> = {};
  const endpoint =
    (config.endpoint ?? '').trim() ||
    `https://s3.${(config.region ?? '').trim() || 'us-east-1'}.amazonaws.com`;
  if (endpoint) secrets.SHIPDROP_S3_ENDPOINT = endpoint;
  const bucket = (config.bucket ?? '').trim();
  if (bucket) secrets.SHIPDROP_S3_BUCKET = bucket;
  const region = (config.region ?? '').trim() || 'auto';
  if (region) secrets.SHIPDROP_S3_REGION = region;
  const accessKeyId = (config.accessKeyId ?? '').trim();
  if (accessKeyId) secrets.SHIPDROP_S3_ACCESS_KEY_ID = accessKeyId;
  const secretAccessKey = (config.secretAccessKey ?? '').trim();
  if (secretAccessKey) secrets.SHIPDROP_S3_SECRET_ACCESS_KEY = secretAccessKey;
  return secrets;
}

export interface SyncRepoSecretsResult {
  ok: boolean;
  synced: string[];
  failed: Array<{ name: string; reason: string }>;
  needsManualSecrets?: boolean;
  reason?: string;
  githubSecretsUrl: string;
  requiredSecretNames: string[];
}

/**
 * Encrypt and sync secrets to GitHub Actions Repository Secrets using the
 * repository's public key (libsodium sealed box). Never returns secret values.
 */
export async function syncRepoSecrets(
  token: string,
  owner: string,
  repo: string,
  secrets: Record<string, string>,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<SyncRepoSecretsResult> {
  const githubSecretsUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/settings/secrets/actions`;
  const repoBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/secrets`;
  const requiredSecretNames = Object.keys(secrets);
  const entries = requiredSecretNames
    .map((name): [string, string] => [name, String(secrets[name] ?? '')])
    .filter(([, value]) => value.length > 0);
  const failed: Array<{ name: string; reason: string }> = [];
  const synced: string[] = [];

  const keyRes = await fetchImpl(`${repoBase}/public-key`, {
    headers: ghHeaders(token),
  });
  if (!keyRes.ok) {
    const detail = await readError(keyRes);
    if (
      keyRes.status === 403 ||
      isWorkflowPermissionError(`HTTP ${keyRes.status}: ${detail}`)
    ) {
      return {
        ok: false,
        synced: [],
        failed: [],
        needsManualSecrets: true,
        reason: detail,
        githubSecretsUrl,
        requiredSecretNames,
      };
    }
    return {
      ok: false,
      synced: [],
      failed: entries.map(([name]) => ({ name, reason: detail })),
      reason: detail,
      githubSecretsUrl,
      requiredSecretNames,
    };
  }

  let keyId = '';
  let publicKey = '';
  try {
    const keyData = (await keyRes.json()) as { key_id?: string; key?: string };
    keyId = typeof keyData.key_id === 'string' ? keyData.key_id : '';
    publicKey = typeof keyData.key === 'string' ? keyData.key : '';
  } catch {
    keyId = '';
    publicKey = '';
  }
  if (!keyId || !publicKey) {
    const reason = 'GitHub did not return a valid Actions public key';
    return {
      ok: false,
      synced: [],
      failed: entries.map(([name]) => ({ name, reason })),
      reason,
      githubSecretsUrl,
      requiredSecretNames,
    };
  }

  let needsManualSecrets = false;
  let manualReason: string | undefined;
  for (const [name, value] of entries) {
    let encryptedValue: string;
    try {
      encryptedValue = encryptGitHubSecret(value, publicKey);
    } catch (error) {
      failed.push({
        name,
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    const res = await fetchImpl(`${repoBase}/${encodeURIComponent(name)}`, {
      method: 'PUT',
      headers: ghHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ encrypted_value: encryptedValue, key_id: keyId }),
    });
    if (res.status === 201 || res.status === 204 || res.ok) {
      synced.push(name);
      continue;
    }
    const detail = await readError(res);
    failed.push({ name, reason: detail });
    if (
      res.status === 403 ||
      isWorkflowPermissionError(`HTTP ${res.status}: ${detail}`)
    ) {
      needsManualSecrets = true;
      manualReason = detail;
    }
  }

  return {
    ok: failed.length === 0 && !needsManualSecrets,
    synced,
    failed,
    needsManualSecrets,
    ...(manualReason || failed.length > 0
      ? { reason: manualReason ?? failed[0]?.reason }
      : {}),
    githubSecretsUrl,
    requiredSecretNames,
  };
}

export interface GithubWorkflowRun {
  id: number;
  runNumber: number;
  status: string;
  conclusion: string | null;
  event: string;
  headBranch: string;
  headSha: string;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
  displayTitle: string;
}

export async function listGithubWorkflowRuns(
  accessToken: string,
  owner: string,
  repo: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<GithubWorkflowRun[]> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/shipdrop.yml/runs?per_page=20`,
    { headers: ghHeaders(accessToken) }
  );
  if (!res.ok) throw new Error(`GitHub workflow runs fetch failed: ${await readError(res)}`);
  const data = (await res.json()) as { workflow_runs?: Array<Record<string, unknown>> };
  const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  return runs.map((run) => ({
    id: Number(run.id ?? 0),
    runNumber: Number(run.run_number ?? 0),
    status: String(run.status ?? ''),
    conclusion: typeof run.conclusion === 'string' ? run.conclusion : null,
    event: String(run.event ?? ''),
    headBranch: String(run.head_branch ?? ''),
    headSha: String(run.head_sha ?? ''),
    createdAt: String(run.created_at ?? ''),
    updatedAt: String(run.updated_at ?? ''),
    htmlUrl: String(run.html_url ?? ''),
    displayTitle: String(run.display_title ?? run.name ?? 'Workflow run'),
  }));
}

export interface GithubLogStep {
  number: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface GithubLogJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  htmlUrl: string;
  steps: GithubLogStep[];
}

export interface GithubRunLogSummary {
  runId: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  name: string;
  headSha: string;
  jobs: GithubLogJob[];
  logs: Array<{ name: string; text: string }>;
}

export async function getGithubRunLogs(input: {
  accessToken: string;
  owner: string;
  repo: string;
  runId: string | number;
  fetchImpl?: FetchLike;
}): Promise<GithubRunLogSummary> {
  const fetchImpl = input.fetchImpl ?? (fetch as unknown as FetchLike);
  const repoBase = `https://api.github.com/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`;
  const runId = String(input.runId);

  let runMeta: {
    status?: string;
    conclusion?: string | null;
    html_url?: string;
    name?: string;
    head_sha?: string;
  } = {};
  try {
    const runRes = await fetchImpl(`${repoBase}/actions/runs/${runId}`, {
      headers: ghHeaders(input.accessToken),
    });
    if (runRes.ok) {
      runMeta = (await runRes.json()) as typeof runMeta;
    }
  } catch {
    runMeta = {};
  }

  const jobsRes = await fetchImpl(`${repoBase}/actions/runs/${runId}/jobs`, {
    headers: ghHeaders(input.accessToken),
  });
  if (!jobsRes.ok) {
    throw new Error(`GitHub run jobs fetch failed: ${await readError(jobsRes)}`);
  }
  const jobsData = (await jobsRes.json()) as { jobs?: Array<Record<string, unknown>> };
  const jobs: GithubLogJob[] = (Array.isArray(jobsData.jobs) ? jobsData.jobs : []).map(
    (job) => {
      const rawSteps = Array.isArray(job.steps) ? (job.steps as Array<Record<string, unknown>>) : [];
      return {
        id: Number(job.id ?? 0),
        name: String(job.name ?? 'Job'),
        status: String(job.status ?? ''),
        conclusion: typeof job.conclusion === 'string' ? job.conclusion : null,
        startedAt: typeof job.started_at === 'string' ? job.started_at : null,
        completedAt: typeof job.completed_at === 'string' ? job.completed_at : null,
        htmlUrl: String(job.html_url ?? ''),
        steps: rawSteps.map((step) => ({
          number: Number(step.number ?? 0),
          name: String(step.name ?? ''),
          status: String(step.status ?? ''),
          conclusion: typeof step.conclusion === 'string' ? step.conclusion : null,
          startedAt: typeof step.started_at === 'string' ? step.started_at : null,
          completedAt: typeof step.completed_at === 'string' ? step.completed_at : null,
        })),
      };
    }
  );

  const logs: Array<{ name: string; text: string }> = [];
  try {
    const logsRes = await fetchImpl(`${repoBase}/actions/runs/${runId}/logs`, {
      headers: ghHeaders(input.accessToken, {
        accept: 'application/vnd.github+json, application/zip, */*',
      }),
    });
    if (logsRes.ok) {
      const contentType = logsRes.headers.get('content-type') || '';
      const buffer = new Uint8Array(await logsRes.arrayBuffer());
      const looksLikeZip =
        /zip/i.test(contentType) ||
        (buffer.length >= 4 &&
          buffer[0] === 0x50 &&
          buffer[1] === 0x4b &&
          buffer[2] === 0x03 &&
          buffer[3] === 0x04);
      if (looksLikeZip) {
        try {
          const unzipped = unzipSync(buffer);
          for (const [name, data] of Object.entries(unzipped)) {
            logs.push({
              name,
              text: new TextDecoder().decode(data).slice(0, 20000),
            });
          }
        } catch {
          // Ignore malformed zip archives.
        }
      } else if (buffer.length > 0) {
        logs.push({
          name: 'run.log',
          text: new TextDecoder().decode(buffer).slice(0, 20000),
        });
      }
    }
  } catch {
    // Logs are optional; job metadata is still returned.
  }

  return {
    runId,
    status: String(runMeta.status ?? ''),
    conclusion: typeof runMeta.conclusion === 'string' ? runMeta.conclusion : null,
    htmlUrl: String(runMeta.html_url ?? ''),
    name: String(runMeta.name ?? 'ShipDrop Deploy'),
    headSha: String(runMeta.head_sha ?? ''),
    jobs,
    logs,
  };
}
