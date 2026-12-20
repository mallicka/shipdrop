import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../src/app';
import {
  checkSlugAvailability,
  deploySite,
  generateUniqueSlugSuffix,
  listSites,
  registerGitHubSite,
  siteExists,
  SiteConflictError,
} from '../src/lib/s3';
import type { StorageConfig } from '../src/lib/types';
import { startMockS3, type MockS3Server } from './mock-s3';

let mock: MockS3Server;
let baseConfig: StorageConfig;

const enc = new TextEncoder();

const HTML = '<!DOCTYPE html><html><head></head><body>Hello</body></html>';

function normalizeFiles(paths: string[]) {
  return paths.map((path) => ({
    path,
    data: enc.encode(path.endsWith('.html') ? HTML : 'console.log(1)'),
  }));
}

function deployForm(fields: {
  slug?: string;
  mode?: string;
  autoResolveSlug?: string;
  files?: Array<{ name: string; path?: string; data?: string }>;
}): Promise<Response> {
  const form = new FormData();
  form.append('config', JSON.stringify(baseConfig));
  if (fields.slug !== undefined) form.append('slug', fields.slug);
  if (fields.mode !== undefined) form.append('mode', fields.mode);
  if (fields.autoResolveSlug !== undefined) {
    form.append('autoResolveSlug', fields.autoResolveSlug);
  }
  const files = fields.files ?? [{ name: 'index.html' }];
  form.append('paths', JSON.stringify(files.map((f) => f.path ?? f.name)));
  for (const file of files) {
    form.append(
      'files',
      new File([enc.encode(file.data ?? HTML)], file.name, { type: 'text/html' }),
      file.name
    );
  }
  const app = createApp();
  return Promise.resolve(app.request('/api/deploy', { method: 'POST', body: form }));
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
    publicBaseUrl: 'https://cdn.example.com',
  };
});

afterAll(() => {
  mock.stop();
});

beforeEach(() => {
  for (const key of mock.listKeys()) mock.objects.delete(key);
});

describe('generateUniqueSlugSuffix', () => {
  test('returns 7 lowercase hex characters and varies between calls', () => {
    const a = generateUniqueSlugSuffix();
    const b = generateUniqueSlugSuffix();
    expect(a).toMatch(/^[0-9a-f]{7}$/);
    expect(b).toMatch(/^[0-9a-f]{7}$/);
    expect(a).not.toBe(b);
  });
});

describe('siteExists and checkSlugAvailability', () => {
  test('siteExists is false for an empty prefix and true once objects exist under the exact slug prefix', async () => {
    expect(await siteExists(baseConfig, 'alpha')).toBe(false);
    mock.putObject('sites/alpha/index.html', HTML, 'text/html');
    expect(await siteExists(baseConfig, 'alpha')).toBe(true);
    // Prefix overlap does not count as the same site.
    expect(await siteExists(baseConfig, 'alp')).toBe(false);
    mock.putObject('sites/alpha-two/index.html', HTML, 'text/html');
    expect(await siteExists(baseConfig, 'alpha')).toBe(true);
  });

  test('checkSlugAvailability reports available slugs and suggests a verified-free suffixed slug on collision', async () => {
    const free = await checkSlugAvailability(baseConfig, 'fresh-site');
    expect(free).toEqual({
      ok: true,
      slug: 'fresh-site',
      available: true,
      suggestedSlug: 'fresh-site',
    });

    mock.putObject('sites/taken/index.html', HTML, 'text/html');
    const taken = await checkSlugAvailability(baseConfig, 'taken');
    expect(taken.ok).toBe(true);
    expect(taken.slug).toBe('taken');
    expect(taken.available).toBe(false);
    expect(taken.suggestedSlug).toMatch(/^taken-[0-9a-f]{7}$/);
    expect(taken.suggestedSlug).not.toBe('taken');
    expect(await siteExists(baseConfig, taken.suggestedSlug)).toBe(false);
  });

  test('checkSlugAvailability normalizes an unsanitized slug', async () => {
    const result = await checkSlugAvailability(baseConfig, 'My Site!!');
    expect(result.slug).toBe('my-site');
    expect(result.available).toBe(true);
  });
});

describe('deploySite create vs update and hybrid slugs', () => {
  test('mode=create rejects an existing slug with a suggested slug and does not overwrite the site', async () => {
    await deploySite(baseConfig, {
      slug: 'demo',
      files: normalizeFiles(['index.html']),
      env: {},
    });
    const original = new TextDecoder().decode(
      mock.getObject('sites/demo/index.html')!.body
    );

    let conflict: SiteConflictError | null = null;
    try {
      await deploySite(baseConfig, {
        slug: 'demo',
        files: [{ path: 'index.html', data: enc.encode('<html><body>NEW</body></html>') }],
        env: {},
        mode: 'create',
      });
    } catch (error) {
      conflict = error as SiteConflictError;
    }
    expect(conflict).toBeInstanceOf(SiteConflictError);
    expect(conflict!.suggestedSlug).toMatch(/^demo-[0-9a-f]{7}$/);
    expect(
      new TextDecoder().decode(mock.getObject('sites/demo/index.html')!.body)
    ).toBe(original);
  });

  test('mode=create with autoResolveSlug stores the new site under a suffixed slug', async () => {
    await deploySite(baseConfig, {
      slug: 'demo',
      files: normalizeFiles(['index.html']),
      env: {},
    });
    const result = await deploySite(baseConfig, {
      slug: 'demo',
      files: normalizeFiles(['index.html']),
      env: {},
      mode: 'create',
      autoResolveSlug: true,
    });
    expect(result.slug).toMatch(/^demo-[0-9a-f]{7}$/);
    expect(result.slug).not.toBe('demo');
    expect(result.versionId).toBe('v1');
    expect(mock.getObject(`sites/${result.slug}/index.html`)).toBeTruthy();
  });

  test('mode=update and omitted mode keep updating the existing slug with v2, v3', async () => {
    await deploySite(baseConfig, {
      slug: 'existing',
      files: normalizeFiles(['index.html']),
      env: {},
    });
    const updated = await deploySite(baseConfig, {
      slug: 'existing',
      files: normalizeFiles(['index.html']),
      env: {},
      mode: 'update',
    });
    expect(updated.slug).toBe('existing');
    expect(updated.versionId).toBe('v2');
    expect(updated.versionCount).toBe(2);

    const legacy = await deploySite(baseConfig, {
      slug: 'existing',
      files: normalizeFiles(['index.html']),
      env: {},
    });
    expect(legacy.versionId).toBe('v3');
  });

  test('deploySite persists github metadata and listSites returns it', async () => {
    const github = {
      owner: 'acme',
      repo: 'site',
      fullName: 'acme/site',
      branch: 'main',
      workflowPath: '.github/workflows/shipdrop.yml',
      framework: 'vite',
      installCommand: 'npm install',
      buildCommand: 'npm run build',
      outputDir: 'dist',
      enablePreviews: true,
    };
    await deploySite(baseConfig, {
      slug: 'gh-site',
      files: normalizeFiles(['index.html']),
      env: {},
      github,
    });
    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/gh-site/_shipdrop.json')!.body)
    );
    expect(manifest.github).toEqual(github);
    const sites = await listSites(baseConfig);
    const site = sites.find((s) => s.slug === 'gh-site');
    expect(site?.github).toEqual(github);
  });
});

describe('registerGitHubSite', () => {
  const github = {
    owner: 'acme',
    repo: 'site',
    fullName: 'acme/site',
    branch: 'main',
    workflowPath: '.github/workflows/shipdrop.yml',
    framework: 'vite',
    installCommand: 'npm install',
    buildCommand: 'npm run build',
    outputDir: 'dist',
    enablePreviews: true,
  };

  test('writes a placeholder index.html and github manifest so the site appears immediately', async () => {
    const result = await registerGitHubSite(baseConfig, { slug: 'gh-demo', github });
    expect(result.ok).toBe(true);
    expect(result.slug).toBe('gh-demo');
    expect(result.publicUrl).toBe('https://cdn.example.com/sites/gh-demo/index.html');
    expect(result.github).toEqual(github);

    const index = mock.getObject('sites/gh-demo/index.html');
    expect(index).toBeTruthy();
    const html = new TextDecoder().decode(index!.body);
    expect(html).toContain('Building via GitHub Actions');
    expect(index!.contentType).toContain('text/html');

    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/gh-demo/_shipdrop.json')!.body)
    );
    expect(manifest.slug).toBe('gh-demo');
    expect(manifest.github).toEqual(github);

    const sites = await listSites(baseConfig);
    const listed = sites.find((s) => s.slug === 'gh-demo');
    expect(listed?.github?.fullName).toBe('acme/site');
  });

  test('throws SiteConflictError with a suggested slug when the slug exists, and resolves when autoResolveSlug is true', async () => {
    mock.putObject('sites/gh-demo/index.html', HTML, 'text/html');
    let conflict: SiteConflictError | null = null;
    try {
      await registerGitHubSite(baseConfig, { slug: 'gh-demo', github });
    } catch (error) {
      conflict = error as SiteConflictError;
    }
    expect(conflict).toBeInstanceOf(SiteConflictError);
    expect(conflict!.suggestedSlug).toMatch(/^gh-demo-[0-9a-f]{7}$/);

    const resolved = await registerGitHubSite(baseConfig, {
      slug: 'gh-demo',
      github,
      autoResolveSlug: true,
    });
    expect(resolved.slug).toMatch(/^gh-demo-[0-9a-f]{7}$/);
    expect(mock.getObject(`sites/${resolved.slug}/_shipdrop.json`)).toBeTruthy();
  });
});

describe('slug uniqueness HTTP endpoints', () => {
  test('POST /api/sites/check-slug returns availability and a suggestion', async () => {
    const app = createApp();
    mock.putObject('sites/booked/index.html', HTML, 'text/html');

    const freeRes = await app.request('/api/sites/check-slug', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig, slug: 'open' }),
    });
    expect(freeRes.status).toBe(200);
    expect(await freeRes.json()).toEqual({
      ok: true,
      slug: 'open',
      available: true,
      suggestedSlug: 'open',
    });

    const takenRes = await app.request('/api/sites/check-slug', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig, slug: 'booked' }),
    });
    expect(takenRes.status).toBe(200);
    const data = (await takenRes.json()) as {
      ok: boolean;
      slug: string;
      available: boolean;
      suggestedSlug: string;
    };
    expect(data.ok).toBe(true);
    expect(data.slug).toBe('booked');
    expect(data.available).toBe(false);
    expect(data.suggestedSlug).toMatch(/^booked-[0-9a-f]{7}$/);
  });

  test('POST /api/sites/check-slug validates config and slug', async () => {
    const app = createApp();
    const badConfig = await app.request('/api/sites/check-slug', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: { ...baseConfig, bucket: '' }, slug: 'x' }),
    });
    expect(badConfig.status).toBe(400);

    const badSlug = await app.request('/api/sites/check-slug', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig, slug: '***' }),
    });
    expect(badSlug.status).toBe(400);
  });

  test('POST /api/deploy with mode=create returns 409 SLUG_CONFLICT with suggestedSlug', async () => {
    const first = await deployForm({ slug: 'taken-site', mode: 'create' });
    expect(first.status).toBe(200);

    const conflict = await deployForm({ slug: 'taken-site', mode: 'create' });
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
    expect(data.slug).toBe('taken-site');
    expect(data.suggestedSlug).toMatch(/^taken-site-[0-9a-f]{7}$/);
    expect(data.error).toContain('taken-site');
  });

  test('POST /api/deploy with mode=create and autoResolveSlug=true resolves the conflict', async () => {
    await deployForm({ slug: 'auto-site', mode: 'create' });
    const res = await deployForm({
      slug: 'auto-site',
      mode: 'create',
      autoResolveSlug: 'true',
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { slug: string; versionId: string };
    expect(data.slug).toMatch(/^auto-site-[0-9a-f]{7}$/);
    expect(data.versionId).toBe('v1');
  });

  test('POST /api/deploy with mode=update publishes a new version on the existing slug', async () => {
    const created = await deployForm({ slug: 'upd-site', mode: 'create' });
    expect(created.status).toBe(200);
    const updated = await deployForm({ slug: 'upd-site', mode: 'update' });
    expect(updated.status).toBe(200);
    const data = (await updated.json()) as { slug: string; versionId: string };
    expect(data.slug).toBe('upd-site');
    expect(data.versionId).toBe('v2');
  });

  test('PATCH /api/sites/:slug returns 409 SLUG_CONFLICT with suggestedSlug on collision', async () => {
    const app = createApp();
    await deployForm({ slug: 'one', mode: 'create' });
    await deployForm({ slug: 'two', mode: 'create' });
    const res = await app.request('/api/sites/one', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig, newSlug: 'two' }),
    });
    expect(res.status).toBe(409);
    const data = (await res.json()) as {
      ok: boolean;
      code: string;
      error: string;
      slug: string;
      suggestedSlug: string;
    };
    expect(data.ok).toBe(false);
    expect(data.code).toBe('SLUG_CONFLICT');
    expect(data.slug).toBe('two');
    expect(data.suggestedSlug).toMatch(/^two-[0-9a-f]{7}$/);
  });
});
