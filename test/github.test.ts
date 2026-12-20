import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createApp } from '../src/app';
import {
  buildGitHubNewWorkflowUrl,
  checkWorkflowExists,
  commitWorkflowFile,
  detectFramework,
  detectGithubRepo,
  dispatchGithubWorkflow,
  exchangeGithubCode,
  fetchGithubUser,
  generateShipDropWorkflow,
  getGithubRunLogs,
  GithubApiError,
  isWorkflowPermissionError,
  listGithubRepos,
  listGithubWorkflowRuns,
  readGithubSession,
  sealGithubSession,
  testGithubConnection,
  type FetchLike,
} from '../src/lib/github';
import type { RuntimeEnv } from '../src/lib/env';
import type { StorageConfig } from '../src/lib/types';
import { startMockS3, type MockS3Server } from './mock-s3';

const SECRET = 'github-oauth-test-secret-1234567890-abcdef';

function makeEnv(overrides: Partial<RuntimeEnv> = {}): RuntimeEnv {
  return {
    NODE_ENV: 'test',
    SHIPDROP_REQUIRE_AUTH: 'false',
    BETTER_AUTH_SECRET: SECRET,
    GITHUB_OAUTH_SECRET: SECRET,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function setCookiesFrom(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

describe('detectFramework', () => {
  test('detects package managers from lock files', () => {
    const nextPkg = { dependencies: { next: '14.0.0' } };
    expect(detectFramework(nextPkg, ['package.json', 'bun.lock']).packageManager).toBe('bun');
    expect(detectFramework(nextPkg, ['package.json', 'bun.lockb']).packageManager).toBe('bun');
    expect(detectFramework(nextPkg, ['package.json', 'pnpm-lock.yaml']).packageManager).toBe('pnpm');
    expect(detectFramework(nextPkg, ['package.json', 'yarn.lock']).packageManager).toBe('yarn');
    expect(detectFramework(nextPkg, ['package.json', 'package-lock.json']).packageManager).toBe('npm');
  });

  test('detects Next.js static export', () => {
    const result = detectFramework({ dependencies: { next: '14.2.0', react: '18' } }, ['package.json']);
    expect(result.framework).toBe('nextjs');
    expect(result.label).toBe('Next.js (Static Export)');
    expect(result.outputDir).toBe('out');
    expect(result.installCommand).toBe('npm install');
    expect(result.buildCommand).toBe('npm run build');
    expect(result.notes.length).toBeGreaterThan(0);
  });

  test('detects Astro, SvelteKit, Nuxt, CRA and Vite with their output dirs and commands', () => {
    const astro = detectFramework({ devDependencies: { astro: '4' } }, ['package.json']);
    expect(astro.framework).toBe('astro');
    expect(astro.outputDir).toBe('dist');
    expect(astro.buildCommand).toBe('npm run build');

    const svelte = detectFramework({ devDependencies: { '@sveltejs/kit': '2' } }, ['package.json', 'pnpm-lock.yaml']);
    expect(svelte.framework).toBe('sveltekit');
    expect(svelte.label).toBe('SvelteKit');
    expect(svelte.outputDir).toBe('build');
    expect(svelte.packageManager).toBe('pnpm');
    expect(svelte.installCommand).toBe('pnpm install');
    expect(svelte.buildCommand).toBe('pnpm run build');

    const nuxt = detectFramework({ dependencies: { nuxt: '3' } }, ['package.json', 'yarn.lock']);
    expect(nuxt.framework).toBe('nuxt');
    expect(nuxt.outputDir).toBe('.output/public');
    expect(nuxt.buildCommand).toBe('yarn run generate');

    const nuxtNpm = detectFramework({ dependencies: { nuxt: '3' } }, ['package.json', 'bun.lock']);
    expect(nuxtNpm.buildCommand).toBe('bun run generate');

    const cra = detectFramework({ dependencies: { 'react-scripts': '5' } }, ['package.json']);
    expect(cra.framework).toBe('cra');
    expect(cra.label).toBe('Create React App');
    expect(cra.outputDir).toBe('build');

    const vite = detectFramework({ devDependencies: { vite: '5' } }, ['package.json']);
    expect(vite.framework).toBe('vite');
    expect(vite.outputDir).toBe('dist');
    expect(vite.label).toBe('Vite');
  });

  test('detects config files when package.json is missing and falls back to static HTML', () => {
    const astroConfig = detectFramework(null, ['astro.config.mjs', 'index.html']);
    expect(astroConfig.framework).toBe('astro');
    const viteConfig = detectFramework(null, ['vite.config.ts']);
    expect(viteConfig.framework).toBe('vite');
    const staticSite = detectFramework(null, ['index.html', 'styles.css']);
    expect(staticSite.framework).toBe('static');
    expect(staticSite.label).toBe('Static HTML');
    expect(staticSite.installCommand).toBe('');
    expect(staticSite.buildCommand).toBe('');
    expect(staticSite.outputDir).toBe('.');
  });
});

describe('GitHub session cookie encryption', () => {
  test('seals and reads a session payload with AES-GCM and rejects tampering or wrong secrets', async () => {
    const payload = {
      accessToken: 'gho_secret_token',
      user: { login: 'octocat', name: 'The Octocat', avatarUrl: 'https://example.com/a.png' },
    };
    const token = await sealGithubSession(SECRET, payload);
    expect(token.startsWith('v1.')).toBe(true);
    const read = await readGithubSession(SECRET, token);
    expect(read?.accessToken).toBe('gho_secret_token');
    expect(read?.user.login).toBe('octocat');
    expect(read?.user.name).toBe('The Octocat');

    expect(await readGithubSession('other-secret-value', token)).toBeNull();
    expect(await readGithubSession(SECRET, token.slice(0, -2) + 'xx')).toBeNull();
    expect(await readGithubSession(SECRET, null)).toBeNull();
    expect(await readGithubSession(SECRET, 'garbage')).toBeNull();
  });
});

describe('generateShipDropWorkflow', () => {
  test('generates a complete workflow with versioning, live sync, previews and secrets', () => {
    const workflow = generateShipDropWorkflow({
      slug: 'my-site',
      branch: 'main',
      installCommand: 'npm install',
      buildCommand: 'npm run build',
      outputDir: 'dist',
      enablePreviews: true,
      shipdropUrl: 'https://ship.example.com',
    });
    expect(workflow.path).toBe('.github/workflows/shipdrop.yml');
    const yaml = workflow.yaml;
    expect(yaml).toContain('name: ShipDrop Deploy');
    expect(yaml).toContain('push:');
    expect(yaml).toContain('- "main"');
    expect(yaml).toContain('workflow_dispatch:');
    expect(yaml).toContain('pull_request:');
    expect(yaml).toContain('contents: read');
    expect(yaml).toContain('pull-requests: write');
    expect(yaml).toContain('actions/checkout@v7');
    expect(yaml).toContain('actions/setup-node@v7');
    expect(yaml).toContain('actions/github-script@v9');
    expect(yaml).not.toContain('configure-aws-credentials');
    expect(yaml).not.toMatch(/@v4\b/);
    expect(yaml).toContain('node-version: "22"');
    expect(yaml).not.toContain('oven-sh/setup-bun');
    expect(yaml).toContain('run: "npm install"');
    expect(yaml).toContain('run: "npm run build"');
    expect(yaml).toContain('sites/my-site/versions/v-${{ github.run_number }}-${{ github.sha }}/');
    expect(yaml).toContain('sites/my-site/');
    expect(yaml).toContain('--exclude "versions/*"');
    expect(yaml).toContain('--exclude "previews/*"');
    expect(yaml).toContain('sites/my-site/previews/pr-${{ github.event.pull_request.number }}/');
    expect(yaml).toContain('Comment preview URL on pull request');
    expect(yaml).toContain('https://ship.example.com/sites/my-site/previews/pr-');
    for (const secret of [
      'SHIPDROP_S3_ENDPOINT',
      'SHIPDROP_S3_BUCKET',
      'SHIPDROP_S3_REGION',
      'SHIPDROP_S3_ACCESS_KEY_ID',
      'SHIPDROP_S3_SECRET_ACCESS_KEY',
    ]) {
      expect(yaml).toContain(`secrets.${secret}`);
      expect(workflow.requiredSecrets.some((s) => s.name === secret)).toBe(true);
    }
  });

  test('adds Bun setup when commands use bun and omits previews when disabled', () => {
    const workflow = generateShipDropWorkflow({
      slug: 'bun-site',
      branch: 'release',
      installCommand: 'bun install',
      buildCommand: 'bun run build',
      outputDir: 'out',
      enablePreviews: false,
    });
    expect(workflow.yaml).toContain('oven-sh/setup-bun@v2');
    expect(workflow.yaml).not.toContain('pull_request:');
    expect(workflow.yaml).not.toContain('sites/bun-site/previews/');
    expect(workflow.yaml).toContain('- "release"');
    expect(workflow.yaml).toContain('out');
  });

  test('uses direct AWS env vars with R2-safe checksum settings and conditional endpoint args', () => {
    const workflow = generateShipDropWorkflow({
      slug: 'r2-site',
      branch: 'main',
      installCommand: 'npm install',
      buildCommand: 'npm run build',
      outputDir: 'dist',
      enablePreviews: true,
    });
    const yaml = workflow.yaml;
    expect(yaml).not.toContain('configure-aws-credentials');
    expect(yaml).toContain('ENDPOINT_ARGS=()');
    expect(yaml).toContain('ENDPOINT_ARGS=(--endpoint-url "$SHIPDROP_S3_ENDPOINT")');
    expect(yaml).toContain('export AWS_DEFAULT_REGION=auto');
    expect(yaml).toContain('"${ENDPOINT_ARGS[@]}"');
    expect(yaml).toContain('--exclude "_shipdrop.json"');
    expect(yaml).toContain('actions/checkout@v7');
    expect(yaml).toContain('actions/setup-node@v7');
    expect(yaml).toContain('actions/github-script@v9');
    expect(yaml).not.toMatch(/@v4\b/);

    const sections = yaml.split('      - name: ');
    const deploySection = sections.find((s) => s.startsWith('Deploy version and live site'));
    const previewSection = sections.find((s) => s.startsWith('Deploy preview'));
    expect(deploySection).toBeTruthy();
    expect(previewSection).toBeTruthy();
    for (const section of [deploySection!, previewSection!]) {
      expect(section).toContain('AWS_ACCESS_KEY_ID: ${{ secrets.SHIPDROP_S3_ACCESS_KEY_ID }}');
      expect(section).toContain('AWS_SECRET_ACCESS_KEY: ${{ secrets.SHIPDROP_S3_SECRET_ACCESS_KEY }}');
      expect(section).toContain('AWS_DEFAULT_REGION: ${{ secrets.SHIPDROP_S3_REGION }}');
      expect(section).toContain('AWS_REQUEST_CHECKSUM_CALCULATION: when_required');
      expect(section).toContain('AWS_RESPONSE_CHECKSUM_VALIDATION: when_required');
      expect(section).toContain('SHIPDROP_S3_ENDPOINT: ${{ secrets.SHIPDROP_S3_ENDPOINT }}');
      expect(section).toContain('SHIPDROP_S3_BUCKET: ${{ secrets.SHIPDROP_S3_BUCKET }}');
      expect(section).toContain('ENDPOINT_ARGS=()');
      expect(section).toContain('"${ENDPOINT_ARGS[@]}"');
      expect(section).not.toMatch(/aws s3 sync[^\n]*--endpoint-url/);
    }

    const bashCheck = Bun.spawnSync(['bash', '-n'], { stdin: new TextEncoder().encode(extractRunScript(deploySection!)) });
    expect(bashCheck.exitCode).toBe(0);
    const previewBashCheck = Bun.spawnSync(['bash', '-n'], { stdin: new TextEncoder().encode(extractRunScript(previewSection!)) });
    expect(previewBashCheck.exitCode).toBe(0);
  });
});

function extractRunScript(section: string): string {
  const lines = section.split('\n');
  const start = lines.findIndex((line) => line.trim() === 'run: |');
  if (start === -1) return '';
  const scriptLines: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('          ')) {
      scriptLines.push(line.slice(10));
    } else if (line.trim() === '') {
      scriptLines.push('');
    } else {
      break;
    }
  }
  return scriptLines.join('\n') + '\n';
}

describe('GitHub API helpers with injected fetch', () => {
  test('exchangeGithubCode exchanges a code for a token and surfaces errors', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ access_token: 'gho_abc' });
    };
    const token = await exchangeGithubCode({
      clientId: 'cid',
      clientSecret: 'csecret',
      code: 'code123',
      redirectUri: 'http://localhost/api/github/callback',
      fetchImpl,
    });
    expect(token).toBe('gho_abc');
    expect(calls[0].url).toBe('https://github.com/login/oauth/access_token');
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body).toEqual({
      client_id: 'cid',
      client_secret: 'csecret',
      code: 'code123',
      redirect_uri: 'http://localhost/api/github/callback',
    });

    const failing: FetchLike = async () => jsonResponse({ error: 'bad_verification_code', error_description: 'Bad code' }, 200);
    await expect(
      exchangeGithubCode({
        clientId: 'cid',
        clientSecret: 'csecret',
        code: 'bad',
        redirectUri: 'http://localhost/cb',
        fetchImpl: failing,
      })
    ).rejects.toThrow('Bad code');
  });

  test('fetchGithubUser and listGithubRepos map API responses to compact objects', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (String(url).includes('/user/repos')) {
        return jsonResponse([
          {
            full_name: 'acme/site',
            owner: { login: 'acme' },
            name: 'site',
            default_branch: 'main',
            private: false,
            updated_at: '2026-01-01T00:00:00Z',
            html_url: 'https://github.com/acme/site',
            language: 'TypeScript',
            description: 'Acme marketing site',
          },
          {
            full_name: 'acme/plain',
            owner: { login: 'acme' },
            name: 'plain',
            default_branch: 'main',
            private: true,
            updated_at: '2026-01-02T00:00:00Z',
            html_url: 'https://github.com/acme/plain',
            language: null,
            description: null,
          },
        ]);
      }
      return jsonResponse({ login: 'octocat', name: 'Octo', avatar_url: 'https://a/b.png' });
    };
    const user = await fetchGithubUser('tok', fetchImpl);
    expect(user).toEqual({ login: 'octocat', name: 'Octo', avatarUrl: 'https://a/b.png' });

    const repos = await listGithubRepos('tok', fetchImpl);
    expect(repos).toEqual([
      {
        fullName: 'acme/site',
        owner: 'acme',
        name: 'site',
        defaultBranch: 'main',
        private: false,
        updatedAt: '2026-01-01T00:00:00Z',
        htmlUrl: 'https://github.com/acme/site',
        language: 'TypeScript',
        description: 'Acme marketing site',
      },
      {
        fullName: 'acme/plain',
        owner: 'acme',
        name: 'plain',
        defaultBranch: 'main',
        private: true,
        updatedAt: '2026-01-02T00:00:00Z',
        htmlUrl: 'https://github.com/acme/plain',
        language: null,
        description: null,
      },
    ]);
  });

  test('testGithubConnection verifies user, scopes, rate limit and repo access', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (String(url).includes('/user/repos')) {
        return jsonResponse([], 200);
      }
      return jsonResponse(
        { login: 'octocat', name: 'The Octocat', avatar_url: 'https://a/b.png' },
        200,
        {
          'x-oauth-scopes': 'repo, workflow, read:user',
          'x-ratelimit-remaining': '4987',
          'x-ratelimit-limit': '5000',
        }
      );
    };
    const result = await testGithubConnection('gho_tok', fetchImpl);
    expect(result.ok).toBe(true);
    expect(result.connected).toBe(true);
    expect(result.user).toEqual({
      login: 'octocat',
      name: 'The Octocat',
      avatarUrl: 'https://a/b.png',
    });
    expect(result.scopes).toEqual(['repo', 'workflow', 'read:user']);
    expect(result.rateLimit).toEqual({ remaining: 4987, limit: 5000 });
    expect(result.repoAccessOk).toBe(true);
    expect(typeof result.latencyMs).toBe('number');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.message).toContain('@octocat');
  });

  test('testGithubConnection reports an actionable error for an expired or revoked token', async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse({ message: 'Bad credentials' }, 401);
    const result = await testGithubConnection('gho_bad', fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.connected).toBe(false);
    expect(result.repoAccessOk).toBe(false);
    expect(result.error).toContain('expired');
    expect(result.error?.toLowerCase()).toContain('connect');
  });

  test('testGithubConnection reports repo access failures while keeping the verified user', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (String(url).includes('/user/repos')) {
        return jsonResponse({ message: 'Resource not accessible' }, 403);
      }
      return jsonResponse({ login: 'octocat', name: 'Octo', avatar_url: '' });
    };
    const result = await testGithubConnection('gho_tok', fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.connected).toBe(true);
    expect(result.user?.login).toBe('octocat');
    expect(result.repoAccessOk).toBe(false);
    expect(result.error).toContain('Repository access failed');
  });

  test('detectGithubRepo reads the root listing and decodes package.json', async () => {
    const pkg = { dependencies: { vite: '5.0.0' } };
    const encoded = Buffer.from(JSON.stringify(pkg)).toString('base64');
    const fetchImpl: FetchLike = async (url) => {
      const u = String(url);
      if (u.includes('/contents/package.json')) {
        return jsonResponse({ content: encoded, encoding: 'base64' });
      }
      if (u.includes('/contents')) {
        return jsonResponse([{ name: 'package.json' }, { name: 'vite.config.ts' }]);
      }
      return jsonResponse({}, 404);
    };
    const detection = await detectGithubRepo('tok', 'acme', 'site', fetchImpl);
    expect(detection.framework).toBe('vite');
    expect(detection.outputDir).toBe('dist');
  });

  test('commitWorkflowFile creates a new file and updates using the existing sha', async () => {
    const puts: Array<{ url: string; body: Record<string, unknown> }> = [];
    let existing = false;
    const fetchImpl: FetchLike = async (url, init) => {
      const u = String(url);
      if (init?.method === 'PUT') {
        puts.push({ url: u, body: JSON.parse(String(init.body)) });
        return jsonResponse({ content: { sha: existing ? 'new-sha' : 'created-sha' } }, existing ? 200 : 201);
      }
      if (existing && u.includes('contents/.github/workflows/shipdrop.yml')) {
        return jsonResponse({ sha: 'old-sha' });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    };

    const created = await commitWorkflowFile({
      accessToken: 'tok',
      owner: 'acme',
      repo: 'site',
      branch: 'main',
      yaml: 'name: ShipDrop Deploy\n',
      fetchImpl,
    });
    expect(created.ok).toBe(true);
    expect(created.updated).toBe(false);
    expect(created.path).toBe('.github/workflows/shipdrop.yml');
    expect(created.sha).toBe('created-sha');
    expect(puts[0].url).toContain('/repos/acme/site/contents/.github/workflows/shipdrop.yml');
    expect(puts[0].body.branch).toBe('main');
    expect(puts[0].body.sha).toBeUndefined();
    expect(Buffer.from(String(puts[0].body.content), 'base64').toString('utf8')).toBe(
      'name: ShipDrop Deploy\n'
    );

    existing = true;
    const updated = await commitWorkflowFile({
      accessToken: 'tok',
      owner: 'acme',
      repo: 'site',
      branch: 'main',
      yaml: 'name: Updated\n',
      fetchImpl,
    });
    expect(updated.updated).toBe(true);
    expect(puts[1].body.sha).toBe('old-sha');
  });

  test('dispatchGithubWorkflow posts ref to workflow dispatches', async () => {
    let called: { url: string; body: unknown } | null = null;
    const fetchImpl: FetchLike = async (url, init) => {
      called = { url: String(url), body: JSON.parse(String(init?.body)) };
      return new Response(null, { status: 204 });
    };
    const result = await dispatchGithubWorkflow({
      accessToken: 'tok',
      owner: 'acme',
      repo: 'site',
      branch: 'main',
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    expect(result.ref).toBe('main');
    expect(called!.url).toContain('/repos/acme/site/actions/workflows/shipdrop.yml/dispatches');
    expect(called!.body).toEqual({ ref: 'main' });
  });

  test('listGithubWorkflowRuns and getGithubRunLogs return structured summaries with zip logs', async () => {
    const zip = zipSync({ 'deploy/1_Build.txt': strToU8('build ok\nline 2') });
    const fetchImpl: FetchLike = async (url) => {
      const u = String(url);
      if (u.endsWith('/runs?per_page=20') || u.includes('/runs?')) {
        return jsonResponse({
          workflow_runs: [
            {
              id: 55,
              run_number: 7,
              status: 'completed',
              conclusion: 'success',
              event: 'push',
              head_branch: 'main',
              head_sha: 'abcdef1234',
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:05:00Z',
              html_url: 'https://github.com/acme/site/actions/runs/55',
              display_title: 'ShipDrop Deploy',
            },
          ],
        });
      }
      if (u.endsWith('/actions/runs/55')) {
        return jsonResponse({
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/acme/site/actions/runs/55',
          name: 'ShipDrop Deploy',
          head_sha: 'abcdef1234',
        });
      }
      if (u.endsWith('/actions/runs/55/jobs')) {
        return jsonResponse({
          jobs: [
            {
              id: 9,
              name: 'deploy',
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-01-01T00:00:10Z',
              completed_at: '2026-01-01T00:04:00Z',
              html_url: 'https://github.com/acme/site/actions/runs/55/job/9',
              steps: [
                { number: 1, name: 'Checkout', status: 'completed', conclusion: 'success', started_at: '2026-01-01T00:00:11Z', completed_at: '2026-01-01T00:00:12Z' },
                { number: 2, name: 'Build', status: 'completed', conclusion: 'success' },
              ],
            },
          ],
        });
      }
      if (u.endsWith('/actions/runs/55/logs')) {
        return new Response(zip, { status: 200, headers: { 'content-type': 'application/zip' } });
      }
      return jsonResponse({ message: 'not found' }, 404);
    };

    const runs = await listGithubWorkflowRuns('tok', 'acme', 'site', fetchImpl);
    expect(runs).toHaveLength(1);
    expect(runs[0].id).toBe(55);
    expect(runs[0].runNumber).toBe(7);
    expect(runs[0].conclusion).toBe('success');

    const logs = await getGithubRunLogs({ accessToken: 'tok', owner: 'acme', repo: 'site', runId: 55, fetchImpl });
    expect(logs.runId).toBe('55');
    expect(logs.status).toBe('completed');
    expect(logs.conclusion).toBe('success');
    expect(logs.jobs).toHaveLength(1);
    expect(logs.jobs[0].steps).toHaveLength(2);
    expect(logs.jobs[0].steps[1].name).toBe('Build');
    expect(logs.logs).toHaveLength(1);
    expect(logs.logs[0].name).toBe('deploy/1_Build.txt');
    expect(logs.logs[0].text).toContain('build ok');
  });
});

describe('GitHub API endpoints', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('status returns configured false and connected false without env vars', async () => {
    const app = createApp();
    const res = await app.request('/api/github/status', undefined, makeEnv({ GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined }));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; configured: boolean; connected: boolean; user?: unknown };
    expect(data.ok).toBe(true);
    expect(data.configured).toBe(false);
    expect(data.connected).toBe(false);
    expect(data.user).toBeUndefined();
  });

  test('login returns 503 when unconfigured, and redirects with state cookie when configured', async () => {
    const app = createApp();
    const unconfigured = await app.request('/api/github/login', undefined, makeEnv({ GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined }));
    expect(unconfigured.status).toBe(503);

    const env = makeEnv({ GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'client-secret' });
    const res = await app.request('http://localhost:3000/api/github/login', undefined, env);
    expect(res.status).toBe(302);
    const location = res.headers.get('location') || '';
    expect(location).toStartWith('https://github.com/login/oauth/authorize?');
    expect(location).toContain('client_id=client-id');
    expect(location).toContain('redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fapi%2Fgithub%2Fcallback');
    expect(location).toContain('scope=repo,workflow');
    const stateParam = new URL(location).searchParams.get('state');
    expect(stateParam).toBeTruthy();
    const cookies = setCookiesFrom(res);
    expect(cookies.some((c) => c.startsWith(`shipdrop_gh_state=${stateParam}`) && c.includes('HttpOnly'))).toBe(true);
  });

  test('callback rejects state mismatch and completes the exchange with matching state', async () => {
    const app = createApp();
    const env = makeEnv({ GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'client-secret' });

    const bad = await app.request('http://localhost:3000/api/github/callback?code=abc&state=expected', {
      headers: { cookie: 'shipdrop_gh_state=other' },
    }, env);
    expect(bad.status).toBe(400);

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://github.com/login/oauth/access_token') {
        return jsonResponse({ access_token: 'gho_token' });
      }
      if (url === 'https://api.github.com/user') {
        return jsonResponse({ login: 'octocat', name: 'Octo', avatar_url: 'https://a/b.png' });
      }
      return jsonResponse({ message: 'not found' }, 404);
    }) as typeof fetch;

    const ok = await app.request('http://localhost:3000/api/github/callback?code=abc&state=goodstate', {
      headers: { cookie: 'shipdrop_gh_state=goodstate' },
    }, env);
    expect(ok.status).toBe(302);
    expect(ok.headers.get('location')).toBe('/?github=connected');
    const cookies = setCookiesFrom(ok);
    const sessionCookie = cookies.find((c) => c.startsWith('shipdrop_gh_session='));
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Lax');
    expect(cookies.some((c) => c.startsWith('shipdrop_gh_state=') && c.includes('Max-Age=0'))).toBe(true);

    const tokenValue = sessionCookie!.split(';')[0].split('=').slice(1).join('=');
    const statusRes = await app.request('/api/github/status', {
      headers: { cookie: `shipdrop_gh_session=${tokenValue}` },
    }, env);
    const statusData = (await statusRes.json()) as { configured: boolean; connected: boolean; user: { login: string } };
    expect(statusData.configured).toBe(true);
    expect(statusData.connected).toBe(true);
    expect(statusData.user.login).toBe('octocat');
  });

  test('workflow preview works without GitHub OAuth configured', async () => {
    const app = createApp();
    const res = await app.request(
      '/api/github/workflow/preview',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slug: 'demo-site',
          branch: 'main',
          installCommand: 'npm install',
          buildCommand: 'npm run build',
          outputDir: 'dist',
          enablePreviews: true,
        }),
      },
      makeEnv({ GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined })
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { path: string; yaml: string; requiredSecrets: Array<{ name: string }> };
    expect(data.path).toBe('.github/workflows/shipdrop.yml');
    expect(data.yaml).toContain('sites/demo-site/versions/');
    expect(data.requiredSecrets).toHaveLength(5);
  });

  test('repo endpoints require a connected GitHub session', async () => {
    const app = createApp();
    for (const path of [
      '/api/github/repos',
      '/api/github/repos/acme/site/detect',
      '/api/github/repos/acme/site/runs',
      '/api/github/repos/acme/site/runs/1/logs',
    ]) {
      const res = await app.request(path, undefined, makeEnv());
      expect(res.status).toBe(401);
    }
    const dispatch = await app.request(
      '/api/github/repos/acme/site/dispatch',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      makeEnv()
    );
    expect(dispatch.status).toBe(401);
  });

  test('repo endpoints use the encrypted session cookie and injected global fetch', async () => {
    const app = createApp();
    const env = makeEnv({ GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csecret' });
    const token = await sealGithubSession(SECRET, {
      accessToken: 'gho_test',
      user: { login: 'octocat', name: 'Octo', avatarUrl: '' },
    });
    const cookie = `shipdrop_gh_session=${token}`;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/user/repos')) {
        return jsonResponse([
          {
            full_name: 'acme/site',
            owner: { login: 'acme' },
            name: 'site',
            default_branch: 'main',
            private: false,
            updated_at: '',
            html_url: 'https://github.com/acme/site',
          },
        ]);
      }
      if (url.includes('/contents/package.json')) {
        const encoded = Buffer.from(JSON.stringify({ dependencies: { astro: '4' } })).toString('base64');
        return jsonResponse({ content: encoded, encoding: 'base64' });
      }
      if (init?.method === 'PUT' && url.includes('/contents/.github/workflows/shipdrop.yml')) {
        return jsonResponse({ content: { sha: 'sha123' } }, 201);
      }
      if (url.includes('/actions/workflows/shipdrop.yml/runs')) {
        return jsonResponse({ workflow_runs: [{ id: 1, run_number: 1, status: 'completed', conclusion: 'success', event: 'push', head_branch: 'main', head_sha: 'abc', created_at: '', updated_at: '', html_url: '', display_title: 'Deploy' }] });
      }
      if (url.includes('/actions/workflows/shipdrop.yml/dispatches')) {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/contents')) return jsonResponse([{ name: 'package.json' }]);
      if (url.includes('/contents/.github/workflows/shipdrop.yml')) {
        return jsonResponse({ message: 'Not Found' }, 404);
      }
      return jsonResponse({ message: 'not found' }, 404);
    }) as typeof fetch;

    const repos = await app.request('/api/github/repos', { headers: { cookie } }, env);
    expect(repos.status).toBe(200);
    const repoData = (await repos.json()) as Array<{ fullName: string }>;
    expect(repoData[0].fullName).toBe('acme/site');

    const detect = await app.request('/api/github/repos/acme/site/detect', { headers: { cookie } }, env);
    expect(detect.status).toBe(200);
    expect(((await detect.json()) as { framework: string }).framework).toBe('astro');

    const commit = await app.request(
      '/api/github/repos/acme/site/workflow',
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ branch: 'main', slug: 'demo' }),
      },
      env
    );
    expect(commit.status).toBe(200);
    expect(((await commit.json()) as { sha: string }).sha).toBe('sha123');

    const dispatch = await app.request(
      '/api/github/repos/acme/site/dispatch',
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ branch: 'main' }),
      },
      env
    );
    expect(dispatch.status).toBe(200);

    const runs = await app.request('/api/github/repos/acme/site/runs', { headers: { cookie } }, env);
    expect(runs.status).toBe(200);
    expect(((await runs.json()) as Array<{ id: number }>)[0].id).toBe(1);
  });

  test('logout clears the GitHub session cookie', async () => {
    const app = createApp();
    const res = await app.request('/api/github/logout', { method: 'POST' }, makeEnv());
    expect(res.status).toBe(200);
    const cookies = setCookiesFrom(res);
    expect(cookies.some((c) => c.startsWith('shipdrop_gh_session=') && c.includes('Max-Age=0'))).toBe(true);
  });
});

describe('GitHub connection test endpoint', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('GET and POST /api/github/test return 401 when GitHub is not connected', async () => {
    const app = createApp();
    for (const method of ['GET', 'POST'] as const) {
      const res = await app.request('/api/github/test', { method }, makeEnv());
      expect(res.status).toBe(401);
      const data = (await res.json()) as { ok: boolean; connected: boolean; error: string };
      expect(data.ok).toBe(false);
      expect(data.connected).toBe(false);
      expect(data.error).toBe('Not connected to GitHub. Click Connect GitHub first.');
    }
  });

  test('GET /api/github/test performs a live check with the encrypted session cookie', async () => {
    const app = createApp();
    const token = await sealGithubSession(SECRET, {
      accessToken: 'gho_test',
      user: { login: 'octocat', name: 'Octo', avatarUrl: '' },
    });
    const cookie = `shipdrop_gh_session=${token}`;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/user/repos?per_page=1')) {
        return jsonResponse([], 200, { 'x-ratelimit-remaining': '4998', 'x-ratelimit-limit': '5000' });
      }
      if (url === 'https://api.github.com/user') {
        return jsonResponse(
          { login: 'octocat', name: 'The Octocat', avatar_url: 'https://a/b.png' },
          200,
          {
            'x-oauth-scopes': 'repo, workflow',
            'x-ratelimit-remaining': '4999',
            'x-ratelimit-limit': '5000',
          }
        );
      }
      return jsonResponse({ message: 'not found' }, 404);
    }) as typeof fetch;

    const res = await app.request('/api/github/test', { headers: { cookie } }, makeEnv());
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      connected: boolean;
      user: { login: string; name: string; avatarUrl: string };
      scopes: string[];
      rateLimit: { remaining: number; limit: number };
      latencyMs: number;
      repoAccessOk: boolean;
      message: string;
    };
    expect(data.ok).toBe(true);
    expect(data.connected).toBe(true);
    expect(data.user.login).toBe('octocat');
    expect(data.scopes).toEqual(['repo', 'workflow']);
    expect(data.rateLimit).toEqual({ remaining: 4999, limit: 5000 });
    expect(data.repoAccessOk).toBe(true);
    expect(typeof data.latencyMs).toBe('number');
    expect(data.message).toContain('octocat');
  });

  test('returns an actionable ok:false result when the token is expired', async () => {
    const app = createApp();
    const token = await sealGithubSession(SECRET, {
      accessToken: 'gho_expired',
      user: { login: 'octocat', name: 'Octo', avatarUrl: '' },
    });
    globalThis.fetch = (async () =>
      jsonResponse({ message: 'Bad credentials' }, 401)) as unknown as typeof fetch;
    const res = await app.request(
      '/api/github/test',
      { method: 'POST', headers: { cookie: `shipdrop_gh_session=${token}` } },
      makeEnv()
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; connected: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.connected).toBe(false);
    expect(data.error).toContain('expired');
  });
});

describe('GitHub workflow fallback helpers', () => {
  test('buildGitHubNewWorkflowUrl encodes owner, repo, branch, workflow path, yaml and message', () => {
    const yaml = 'name: ShipDrop Deploy\non:\n  push:\n    branches:\n      - "main"\n';
    const url = buildGitHubNewWorkflowUrl({
      owner: 'acme',
      repo: 'my site',
      branch: 'feature/release',
      workflowYaml: yaml,
    });
    expect(url).toBe(
      'https://github.com/acme/my%20site/new/feature%2Frelease?filename=' +
        encodeURIComponent('.github/workflows/shipdrop.yml') +
        '&value=' +
        encodeURIComponent(yaml) +
        '&message=' +
        encodeURIComponent('chore: add ShipDrop deploy workflow')
    );
    const custom = buildGitHubNewWorkflowUrl({
      owner: 'acme',
      repo: 'site',
      branch: 'main',
      workflowYaml: yaml,
      commitMessage: 'Add CI workflow',
    });
    expect(custom).toContain('&message=Add%20CI%20workflow');
  });

  test('isWorkflowPermissionError detects 403, workflow PUT 404 and matching messages', async () => {
    expect(isWorkflowPermissionError(new GithubApiError('Forbidden', 403))).toBe(true);
    expect(
      isWorkflowPermissionError(new Error('Resource not accessible by integration'))
    ).toBe(true);
    expect(
      isWorkflowPermissionError(new Error('GitHub is refusing to allow a workflow file update'))
    ).toBe(true);
    expect(isWorkflowPermissionError(new Error('Token is missing workflow scope'))).toBe(true);
    expect(isWorkflowPermissionError(new Error('You do not have permission to do that'))).toBe(true);
    expect(isWorkflowPermissionError(new GithubApiError('Not Found', 404))).toBe(false);
    expect(isWorkflowPermissionError(new Error('network timeout'))).toBe(false);

    const fetchImpl: FetchLike = async (_url, init) => {
      if (init?.method === 'PUT') {
        return jsonResponse({ message: 'Not Found' }, 404);
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    };
    let caught: unknown;
    try {
      await commitWorkflowFile({
        accessToken: 'tok',
        owner: 'acme',
        repo: 'site',
        branch: 'main',
        yaml: 'name: ShipDrop Deploy\n',
        fetchImpl,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GithubApiError);
    expect(isWorkflowPermissionError(caught)).toBe(true);
  });

  test('checkWorkflowExists reads the workflow file and handles 404', async () => {
    const urls: string[] = [];
    const found: FetchLike = async (url) => {
      urls.push(String(url));
      return jsonResponse({
        sha: 'abc123',
        html_url: 'https://github.com/acme/site/blob/main/.github/workflows/shipdrop.yml',
      });
    };
    const exists = await checkWorkflowExists('tok', 'acme', 'site', 'main', found);
    expect(exists).toEqual({
      exists: true,
      sha: 'abc123',
      htmlUrl: 'https://github.com/acme/site/blob/main/.github/workflows/shipdrop.yml',
    });
    expect(urls[0]).toBe(
      'https://api.github.com/repos/acme/site/contents/.github/workflows/shipdrop.yml?ref=main'
    );

    const missing: FetchLike = async () => jsonResponse({ message: 'Not Found' }, 404);
    expect(await checkWorkflowExists('tok', 'acme', 'site', 'main', missing)).toEqual({
      exists: false,
    });
  });
});

describe('POST /api/github/import', () => {
  const originalFetch = globalThis.fetch;
  let mock: MockS3Server;
  let baseConfig: StorageConfig;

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
    for (const key of mock.listKeys()) mock.objects.delete(key);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function cookieHeader(): Promise<string> {
    const token = await sealGithubSession(SECRET, {
      accessToken: 'gho_import',
      user: { login: 'octocat', name: 'Octo', avatarUrl: '' },
    });
    return `shipdrop_gh_session=${token}`;
  }

  function installGithubMock(options: { dispatchFails?: boolean; workflowForbidden?: boolean } = {}) {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (method === 'PUT' && url.includes('/contents/.github/workflows/shipdrop.yml')) {
        if (options.workflowForbidden) {
          return jsonResponse({ message: 'Resource not accessible by integration' }, 403);
        }
        return jsonResponse({ content: { sha: 'new-sha' } }, 201);
      }
      if (url.includes('/contents/.github/workflows/shipdrop.yml') && method === 'GET') {
        return jsonResponse({ message: 'Not Found' }, 404);
      }
      if (url.includes('/actions/workflows/shipdrop.yml/dispatches')) {
        if (options.dispatchFails) {
          return jsonResponse({ message: 'Workflow does not have workflow_dispatch trigger' }, 422);
        }
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ message: 'not found' }, 404);
    }) as typeof fetch;
    return calls;
  }

  async function importRequest(body: Record<string, unknown>, cookie?: string) {
    const app = createApp();
    return app.request(
      '/api/github/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify({ config: baseConfig, ...body }),
      },
      makeEnv()
    );
  }

  test('requires a connected GitHub session', async () => {
    const res = await importRequest({ owner: 'acme', repo: 'site', slug: 'acme-site' });
    expect(res.status).toBe(401);
  });

  test('requires ShipDrop authentication in production auth mode', async () => {
    const cookie = await cookieHeader();
    const app = createApp();
    const env = makeEnv({
      NODE_ENV: 'production',
      SHIPDROP_REQUIRE_AUTH: 'true',
      VERCEL: '1',
      ALLOWED_EMAILS: 'owner@example.com',
    });
    const res = await app.request(
      '/api/github/import',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ config: baseConfig, owner: 'acme', repo: 'site', slug: 'acme-site' }),
      },
      env
    );
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe('UNAUTHORIZED');
  });

  test('reserves the slug, commits the workflow, dispatches it and returns workflow metadata', async () => {
    const cookie = await cookieHeader();
    const calls = installGithubMock();
    const res = await importRequest(
      {
        owner: 'acme',
        repo: 'site',
        slug: 'acme-site',
        branch: 'main',
        installCommand: 'npm install',
        buildCommand: 'npm run build',
        outputDir: 'dist',
        enablePreviews: true,
      },
      cookie
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      slug: string;
      publicUrl: string;
      workflowPath: string;
      workflowUrl: string;
      dispatched: boolean;
      dispatchWarning?: string;
      github: { fullName: string; branch: string; workflowPath: string; framework?: string };
    };
    expect(data.ok).toBe(true);
    expect(data.slug).toBe('acme-site');
    expect(data.publicUrl).toBe('https://cdn.example.com/sites/acme-site/index.html');
    expect(data.workflowPath).toBe('.github/workflows/shipdrop.yml');
    expect(data.workflowUrl).toBe(
      'https://github.com/acme/site/blob/main/.github/workflows/shipdrop.yml'
    );
    expect(data.dispatched).toBe(true);
    expect(data.dispatchWarning).toBeUndefined();
    expect(data.github.fullName).toBe('acme/site');
    expect(data.github.branch).toBe('main');
    expect(data.github.workflowPath).toBe('.github/workflows/shipdrop.yml');

    expect(mock.getObject('sites/acme-site/index.html')).toBeTruthy();
    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/acme-site/_shipdrop.json')!.body)
    );
    expect(manifest.github.fullName).toBe('acme/site');
    expect(manifest.github.enablePreviews).toBe(true);

    const put = calls.find((c) => c.method === 'PUT');
    expect(put).toBeTruthy();
    const yaml = Buffer.from(String((put!.body as { content: string }).content), 'base64').toString('utf8');
    expect(yaml).toContain('sites/acme-site/versions/');
    expect(yaml).toContain('pull_request:');
    expect(calls.some((c) => c.url.includes('/actions/workflows/shipdrop.yml/dispatches'))).toBe(true);
  });

  test('returns 409 REPO_ALREADY_IMPORTED for a duplicate repo unless allowDuplicateRepo is true', async () => {
    const cookie = await cookieHeader();
    installGithubMock();
    const first = await importRequest({ owner: 'acme', repo: 'site', slug: 'first-site' }, cookie);
    expect(first.status).toBe(200);

    const duplicate = await importRequest({ owner: 'ACME', repo: 'Site', slug: 'second-site' }, cookie);
    expect(duplicate.status).toBe(409);
    const data = (await duplicate.json()) as {
      ok: boolean;
      code: string;
      error: string;
      existingSlug: string;
    };
    expect(data.ok).toBe(false);
    expect(data.code).toBe('REPO_ALREADY_IMPORTED');
    expect(data.existingSlug).toBe('first-site');
    expect(data.error).toContain('first-site');

    const allowed = await importRequest(
      { owner: 'acme', repo: 'site', slug: 'second-site', allowDuplicateRepo: true },
      cookie
    );
    expect(allowed.status).toBe(200);
    const allowedData = (await allowed.json()) as { slug: string };
    expect(allowedData.slug).toBe('second-site');
  });

  test('returns 409 SLUG_CONFLICT with suggestedSlug and resolves with autoResolveSlug', async () => {
    const cookie = await cookieHeader();
    installGithubMock();
    mock.putObject('sites/taken/index.html', '<html>taken</html>', 'text/html');

    const conflict = await importRequest({ owner: 'acme', repo: 'fresh', slug: 'taken' }, cookie);
    expect(conflict.status).toBe(409);
    const data = (await conflict.json()) as {
      ok: boolean;
      code: string;
      error: string;
      slug: string;
      suggestedSlug: string;
    };
    expect(data.ok).toBe(false);
    expect(data.code).toBe('SLUG_CONFLICT');
    expect(data.slug).toBe('taken');
    expect(data.suggestedSlug).toMatch(/^taken-[0-9a-f]{7}$/);

    const resolved = await importRequest(
      { owner: 'acme', repo: 'fresh', slug: 'taken', autoResolveSlug: true },
      cookie
    );
    expect(resolved.status).toBe(200);
    const resolvedData = (await resolved.json()) as { slug: string };
    expect(resolvedData.slug).toMatch(/^taken-[0-9a-f]{7}$/);
    expect(mock.getObject(`sites/${resolvedData.slug}/_shipdrop.json`)).toBeTruthy();
  });

  test('dispatch failure is non-fatal and reported as dispatchWarning', async () => {
    const cookie = await cookieHeader();
    installGithubMock({ dispatchFails: true });
    const res = await importRequest(
      { owner: 'acme', repo: 'site', slug: 'warn-site', branch: 'main' },
      cookie
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      dispatched: boolean;
      dispatchWarning?: string;
    };
    expect(data.ok).toBe(true);
    expect(data.dispatched).toBe(false);
    expect(data.dispatchWarning).toContain('dispatch failed');
  });

  test('triggerDispatch=false skips the dispatch call', async () => {
    const cookie = await cookieHeader();
    const calls = installGithubMock();
    const res = await importRequest(
      { owner: 'acme', repo: 'site', slug: 'no-dispatch', branch: 'main', triggerDispatch: false },
      cookie
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; dispatched: boolean };
    expect(data.ok).toBe(true);
    expect(data.dispatched).toBe(false);
    expect(calls.some((c) => c.url.includes('/dispatches'))).toBe(false);
  });

  test('workflow permission error still registers the site and returns a manual workflow fallback', async () => {
    const cookie = await cookieHeader();
    const calls = installGithubMock({ workflowForbidden: true });
    const res = await importRequest(
      { owner: 'acme', repo: 'site', slug: 'manual-site', branch: 'main' },
      cookie
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      slug: string;
      publicUrl: string;
      workflowCommitted: boolean;
      needsManualWorkflow: boolean;
      workflowReason: string;
      workflowPath: string;
      workflowYaml: string;
      oneClickAddUrl: string;
      branch: string;
      owner: string;
      repo: string;
      dispatched: boolean;
      github: { fullName: string };
    };
    expect(data.ok).toBe(true);
    expect(data.slug).toBe('manual-site');
    expect(data.publicUrl).toBe('https://cdn.example.com/sites/manual-site/index.html');
    expect(data.workflowCommitted).toBe(false);
    expect(data.needsManualWorkflow).toBe(true);
    expect(data.workflowReason).toContain('Resource not accessible by integration');
    expect(data.workflowPath).toBe('.github/workflows/shipdrop.yml');
    expect(data.workflowYaml).toContain('name: ShipDrop Deploy');
    expect(data.oneClickAddUrl).toBe(
      buildGitHubNewWorkflowUrl({
        owner: 'acme',
        repo: 'site',
        branch: 'main',
        workflowYaml: data.workflowYaml,
      })
    );
    expect(data.branch).toBe('main');
    expect(data.owner).toBe('acme');
    expect(data.repo).toBe('site');
    expect(data.dispatched).toBe(false);
    expect(data.github.fullName).toBe('acme/site');
    expect(mock.getObject('sites/manual-site/_shipdrop.json')).toBeTruthy();
    expect(calls.some((c) => c.url.includes('/dispatches'))).toBe(false);
  });
});

describe('GitHub workflow fallback endpoints', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function cookieValue(): Promise<string> {
    const token = await sealGithubSession(SECRET, {
      accessToken: 'gho_fallback',
      user: { login: 'octocat', name: 'Octo', avatarUrl: '' },
    });
    return `shipdrop_gh_session=${token}`;
  }

  test('POST /workflow returns structured fallback on 403 permission errors', async () => {
    const cookie = await cookieValue();
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PUT' && url.includes('/contents/.github/workflows/shipdrop.yml')) {
        return jsonResponse({ message: 'Resource not accessible by integration' }, 403);
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;
    const app = createApp();
    const yaml = 'name: ShipDrop Deploy\non: [push]\n';
    const res = await app.request(
      '/api/github/repos/acme/site/workflow',
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ branch: 'release', yaml }),
      },
      makeEnv()
    );
    expect(res.status).toBe(403);
    const data = (await res.json()) as {
      ok: boolean;
      code: string;
      needsManualWorkflow: boolean;
      error: string;
      workflowPath: string;
      workflowYaml: string;
      oneClickAddUrl: string;
      branch: string;
    };
    expect(data.ok).toBe(false);
    expect(data.code).toBe('WORKFLOW_PERMISSION_REQUIRED');
    expect(data.needsManualWorkflow).toBe(true);
    expect(data.error).toContain('Resource not accessible by integration');
    expect(data.workflowPath).toBe('.github/workflows/shipdrop.yml');
    expect(data.workflowYaml).toBe(yaml);
    expect(data.oneClickAddUrl).toBe(
      buildGitHubNewWorkflowUrl({
        owner: 'acme',
        repo: 'site',
        branch: 'release',
        workflowYaml: yaml,
      })
    );
    expect(data.branch).toBe('release');
  });

  test('GET /workflow-status and POST /verify-and-deploy check the file and dispatch when present', async () => {
    const cookie = await cookieValue();
    let fileExists = false;
    let dispatchFails = false;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.includes('/actions/workflows/shipdrop.yml/dispatches')) {
        if (dispatchFails) {
          return jsonResponse({ message: 'Workflow does not have workflow_dispatch trigger' }, 422);
        }
        return new Response(null, { status: 204 });
      }
      if (url.includes('/contents/.github/workflows/shipdrop.yml')) {
        if (!fileExists) return jsonResponse({ message: 'Not Found' }, 404);
        return jsonResponse({
          sha: 'abc123',
          html_url: 'https://github.com/acme/site/blob/main/.github/workflows/shipdrop.yml',
        });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    }) as typeof fetch;
    const app = createApp();
    const env = makeEnv();

    const statusMissing = await app.request(
      '/api/github/repos/acme/site/workflow-status?branch=main',
      { headers: { cookie } },
      env
    );
    expect(statusMissing.status).toBe(200);
    expect(await statusMissing.json()).toEqual({ ok: true, exists: false });

    const verifyMissing = await app.request(
      '/api/github/repos/acme/site/verify-and-deploy',
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ branch: 'main' }),
      },
      env
    );
    expect(verifyMissing.status).toBe(404);
    const missingData = (await verifyMissing.json()) as { ok: boolean; exists: boolean; error: string };
    expect(missingData.ok).toBe(false);
    expect(missingData.exists).toBe(false);
    expect(missingData.error).toBe(
      'Workflow file .github/workflows/shipdrop.yml not found on branch main yet. Click Add Workflow on GitHub and commit it first.'
    );

    fileExists = true;
    const statusFound = await app.request(
      '/api/github/repos/acme/site/workflow-status?branch=main',
      { headers: { cookie } },
      env
    );
    expect(statusFound.status).toBe(200);
    expect(await statusFound.json()).toEqual({
      ok: true,
      exists: true,
      htmlUrl: 'https://github.com/acme/site/blob/main/.github/workflows/shipdrop.yml',
    });

    const verified = await app.request(
      '/api/github/repos/acme/site/verify-and-deploy',
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ branch: 'main' }),
      },
      env
    );
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ ok: true, exists: true, dispatched: true });

    dispatchFails = true;
    const warned = await app.request(
      '/api/github/repos/acme/site/verify-and-deploy',
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ branch: 'main' }),
      },
      env
    );
    expect(warned.status).toBe(200);
    const warnedData = (await warned.json()) as {
      ok: boolean;
      exists: boolean;
      dispatched: boolean;
      dispatchWarning?: string;
    };
    expect(warnedData.ok).toBe(true);
    expect(warnedData.exists).toBe(true);
    expect(warnedData.dispatched).toBe(false);
    expect(warnedData.dispatchWarning).toBeTruthy();
  });
});
