import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../src/app';
import {
  activateSiteVersion,
  deletePreview,
  deleteSiteVersion,
  deployPreview,
  deploySite,
  listPreviews,
  listSiteVersions,
  renameSite,
  VersionActiveError,
  VersionNotFoundError,
} from '../src/lib/s3';
import type { RuntimeEnv } from '../src/lib/env';
import type { StorageConfig } from '../src/lib/types';
import { startMockS3, type MockS3Server } from './mock-s3';

let mock: MockS3Server;
let baseConfig: StorageConfig;
const enc = new TextEncoder();

function makeEnv(overrides: Partial<RuntimeEnv> = {}): RuntimeEnv {
  return {
    NODE_ENV: 'test',
    SHIPDROP_REQUIRE_AUTH: 'false',
    SHIPDROP_PUBLIC_BASE_URL: `${mock.endpoint}/shipdrop`,
    ...overrides,
  };
}

async function deploy(
  slug: string,
  html: string,
  extraFiles: Array<{ path: string; data: string }> = [],
  opts: { note?: string; source?: 'upload' | 'github'; commitSha?: string } = {}
) {
  return deploySite(baseConfig, {
    slug,
    files: [
      { path: 'index.html', data: enc.encode(html) },
      ...extraFiles.map((f) => ({ path: f.path, data: enc.encode(f.data) })),
    ],
    env: { MODE: 'test' },
    ...opts,
  });
}

function jsonRequest(path: string, method: string, body: unknown, env?: RuntimeEnv) {
  const app = createApp();
  return app.request(
    path,
    {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    env
  );
}

function previewForm(slug: string, fields: Record<string, string>, files: Array<{ path: string; data: string }>) {
  const form = new FormData();
  form.append('config', JSON.stringify(baseConfig));
  form.append('env', JSON.stringify({ PREVIEW: '1' }));
  form.append('paths', JSON.stringify(files.map((f) => f.path)));
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  for (const file of files) {
    form.append(
      'files',
      new File([enc.encode(file.data)], file.path.split('/').pop() || 'file'),
      file.path.split('/').pop() || 'file'
    );
  }
  return createApp().request(`/api/sites/${slug}/previews/${fields.previewId}`, {
    method: 'POST',
    body: form,
  }, makeEnv());
}

beforeEach(() => {
  if (!mock) {
    mock = startMockS3({ bucket: 'shipdrop', accessKeyId: 'minioadmin' });
    baseConfig = {
      endpoint: mock.endpoint,
      region: 'us-east-1',
      bucket: 'shipdrop',
      accessKeyId: 'minioadmin',
      secretAccessKey: 'minioadmin',
      forcePathStyle: true,
      publicBaseUrl: `${mock.endpoint}/shipdrop`,
    };
  }
  for (const key of mock.listKeys()) mock.objects.delete(key);
});

afterAll(() => {
  mock?.stop();
});

describe('deploySite versioning', () => {
  test('first deploy writes immutable v1 snapshot and live root', async () => {
    const result = await deploy('ver-site', '<html><body>V1</body></html>', [], {
      note: 'first',
      source: 'upload',
    });
    expect(result.ok).toBe(true);
    expect(result.versionId).toBe('v1');
    expect(result.activeVersion).toBe('v1');
    expect(result.versionCount).toBe(1);
    expect(result.versions?.[0].id).toBe('v1');
    expect(result.versions?.[0].note).toBe('first');
    expect(result.versions?.[0].source).toBe('upload');
    expect(result.versions?.[0].number).toBe(1);
    expect(result.versions?.[0].publicUrl).toContain('/sites/ver-site/versions/v1/index.html');

    const keys = mock.listKeys();
    expect(keys).toContain('sites/ver-site/index.html');
    expect(keys).toContain('sites/ver-site/env.js');
    expect(keys).toContain('sites/ver-site/versions/v1/index.html');
    expect(keys).toContain('sites/ver-site/versions/v1/env.js');

    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/ver-site/_shipdrop.json')!.body)
    );
    expect(manifest.activeVersion).toBe('v1');
    expect(manifest.versionCount).toBe(1);
    expect(manifest.versions).toHaveLength(1);
    expect(manifest.versions[0].id).toBe('v1');
  });

  test('second deploy creates v2, updates live root, keeps v1 intact and cleans stale live files', async () => {
    await deploy('multi', '<html><body>V1</body></html>', [{ path: 'old.js', data: 'old()' }]);
    const v1Index = new TextDecoder().decode(mock.getObject('sites/multi/versions/v1/index.html')!.body);

    const second = await deploy('multi', '<html><body>V2</body></html>', [{ path: 'new.js', data: 'new()' }], {
      note: 'second',
      source: 'github',
      commitSha: 'abc123',
    });
    expect(second.versionId).toBe('v2');
    expect(second.versionCount).toBe(2);
    expect(second.versions?.map((v) => v.id)).toEqual(['v2', 'v1']);
    expect(second.versions?.[0].commitSha).toBe('abc123');
    expect(second.versions?.[0].source).toBe('github');

    const liveHtml = new TextDecoder().decode(mock.getObject('sites/multi/index.html')!.body);
    expect(liveHtml).toContain('V2');
    expect(mock.getObject('sites/multi/new.js')).toBeTruthy();
    expect(mock.getObject('sites/multi/old.js')).toBeUndefined();
    expect(mock.getObject('sites/multi/versions/v1/old.js')).toBeTruthy();
    expect(mock.getObject('sites/multi/versions/v1/new.js')).toBeUndefined();
    expect(new TextDecoder().decode(mock.getObject('sites/multi/versions/v1/index.html')!.body)).toBe(v1Index);
    expect(mock.getObject('sites/multi/versions/v2/index.html')).toBeTruthy();
    expect(mock.getObject('sites/multi/versions/v2/new.js')).toBeTruthy();
  });

  test('deploy keeps existing versions and adds v3 after v1/v2', async () => {
    await deploy('seq', '<html>one</html>');
    await deploy('seq', '<html>two</html>');
    const third = await deploy('seq', '<html>three</html>');
    expect(third.versionId).toBe('v3');
    expect(third.versions?.map((v) => v.id)).toEqual(['v3', 'v2', 'v1']);
  });
});

describe('listSiteVersions', () => {
  test('lists versions newest first with active version', async () => {
    await deploy('listv', '<html>1</html>');
    await deploy('listv', '<html>2</html>');
    const res = await listSiteVersions(baseConfig, 'listv');
    expect(res.ok).toBe(true);
    expect(res.activeVersion).toBe('v2');
    expect(res.versions.map((v) => v.id)).toEqual(['v2', 'v1']);
    expect(res.versions[0].fileCount).toBeGreaterThan(0);
    expect(res.versions[0].envKeys).toEqual(['MODE']);
  });

  test('synthesizes a v1 entry for a legacy site without manifest versions', async () => {
    mock.putObject('sites/legacy/index.html', '<html>legacy</html>', 'text/html; charset=utf-8');
    mock.putObject(
      'sites/legacy/_shipdrop.json',
      JSON.stringify({
        slug: 'legacy',
        createdAt: '2026-01-01T00:00:00.000Z',
        fileCount: 1,
        envKeys: ['A'],
        totalBytes: 11,
        publicUrl: 'http://example.com/sites/legacy/index.html',
      }),
      'application/json'
    );
    const res = await listSiteVersions(baseConfig, 'legacy');
    expect(res.activeVersion).toBe('v1');
    expect(res.versions).toHaveLength(1);
    expect(res.versions[0].id).toBe('v1');
    expect(res.versions[0].fileCount).toBe(1);
    expect(res.versions[0].envKeys).toEqual(['A']);
    expect(res.versions[0].createdAt).toBe('2026-01-01T00:00:00.000Z');
  });

  test('throws SiteNotFoundError for a missing site', async () => {
    await expect(listSiteVersions(baseConfig, 'no-site')).rejects.toThrow(/not found/i);
  });
});

describe('activateSiteVersion', () => {
  test('rolls the live root back to an older version and deletes stale live files', async () => {
    await deploy('roll', '<html>V1</html>', [{ path: 'a.js', data: 'a()' }]);
    await deploy('roll', '<html>V2</html>', [{ path: 'b.js', data: 'b()' }]);

    const res = await activateSiteVersion(baseConfig, 'roll', 'v1');
    expect(res.ok).toBe(true);
    expect(res.activeVersion).toBe('v1');
    expect(res.publicUrl).toBe(`${baseConfig.publicBaseUrl}/sites/roll/index.html`);
    expect(res.versions.map((v) => v.id)).toEqual(['v2', 'v1']);

    expect(new TextDecoder().decode(mock.getObject('sites/roll/index.html')!.body)).toContain('V1');
    expect(mock.getObject('sites/roll/a.js')).toBeTruthy();
    expect(mock.getObject('sites/roll/b.js')).toBeUndefined();
    // Version snapshots stay untouched.
    expect(mock.getObject('sites/roll/versions/v2/b.js')).toBeTruthy();
    expect(mock.getObject('sites/roll/versions/v1/a.js')).toBeTruthy();

    const manifest = JSON.parse(new TextDecoder().decode(mock.getObject('sites/roll/_shipdrop.json')!.body));
    expect(manifest.activeVersion).toBe('v1');
    expect(manifest.versions.map((v: { id: string }) => v.id)).toEqual(['v2', 'v1']);
  });

  test('throws VersionNotFoundError when version prefix does not exist', async () => {
    await deploy('roll-missing', '<html>V1</html>');
    await expect(activateSiteVersion(baseConfig, 'roll-missing', 'v9')).rejects.toBeInstanceOf(
      VersionNotFoundError
    );
  });
});

describe('deleteSiteVersion', () => {
  test('rejects deleting the active version with a clear error', async () => {
    await deploy('delv', '<html>V1</html>');
    await deploy('delv', '<html>V2</html>');
    let error: unknown = null;
    try {
      await deleteSiteVersion(baseConfig, 'delv', 'v2');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(VersionActiveError);
    expect((error as Error).message).toBe(
      'Cannot delete the currently active version. Activate another version first or delete the entire site.'
    );
    expect(mock.getObject('sites/delv/versions/v2/index.html')).toBeTruthy();
  });

  test('deletes an inactive version objects and removes it from the manifest', async () => {
    await deploy('delv2', '<html>V1</html>', [{ path: 'x.js', data: 'x()' }]);
    await deploy('delv2', '<html>V2</html>');
    const res = await deleteSiteVersion(baseConfig, 'delv2', 'v1');
    expect(res.ok).toBe(true);
    expect(res.deletedVersionId).toBe('v1');
    expect(res.deletedCount).toBeGreaterThanOrEqual(3);
    expect(res.versions.map((v) => v.id)).toEqual(['v2']);
    expect(mock.listKeys().some((k) => k.startsWith('sites/delv2/versions/v1/'))).toBe(false);
    expect(mock.getObject('sites/delv2/versions/v2/index.html')).toBeTruthy();
    const manifest = JSON.parse(new TextDecoder().decode(mock.getObject('sites/delv2/_shipdrop.json')!.body));
    expect(manifest.versions.map((v: { id: string }) => v.id)).toEqual(['v2']);
  });

  test('throws VersionNotFoundError for unknown version', async () => {
    await deploy('delv3', '<html>V1</html>');
    await expect(deleteSiteVersion(baseConfig, 'delv3', 'v7')).rejects.toBeInstanceOf(
      VersionNotFoundError
    );
  });
});

describe('version API endpoints', () => {
  test('lists, activates and deletes versions (including POST delete alias)', async () => {
    const app = createApp();
    await deploy('api-ver', '<html>V1</html>');
    await deploy('api-ver', '<html>V2</html>');

    const list = await app.request('/api/sites/api-ver/versions/list', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig }),
    });
    expect(list.status).toBe(200);
    const listData = (await list.json()) as {
      ok: boolean;
      activeVersion: string;
      versions: Array<{ id: string }>;
    };
    expect(listData.ok).toBe(true);
    expect(listData.activeVersion).toBe('v2');
    expect(listData.versions.map((v) => v.id)).toEqual(['v2', 'v1']);

    const activate = await app.request('/api/sites/api-ver/versions/v1/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig }),
    });
    expect(activate.status).toBe(200);
    const activateData = (await activate.json()) as { activeVersion: string };
    expect(activateData.activeVersion).toBe('v1');

    const rejectActive = await app.request('/api/sites/api-ver/versions/v1', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig }),
    });
    expect(rejectActive.status).toBe(400);
    expect(((await rejectActive.json()) as { error: string }).error).toContain(
      'Cannot delete the currently active version'
    );

    const del = await app.request('/api/sites/api-ver/versions/v2', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig }),
    });
    expect(del.status).toBe(200);
    expect(((await del.json()) as { deletedVersionId: string }).deletedVersionId).toBe('v2');

    const delAlias = await app.request('/api/sites/api-ver/versions/v1/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig }),
    });
    expect(delAlias.status).toBe(400);
  });

  test('returns 404 for missing version and 400 for invalid slug', async () => {
    await deploy('api-ver2', '<html>V1</html>');
    const missing = await jsonRequest('/api/sites/api-ver2/versions/v9/activate', 'POST', {
      config: baseConfig,
    });
    expect(missing.status).toBe(404);
    const badSlug = await jsonRequest('/api/sites/Bad_Slug/versions/list', 'POST', {
      config: baseConfig,
    });
    expect(badSlug.status).toBe(400);
  });

  test('requires auth when auth is enabled', async () => {
    const env = makeEnv({ SHIPDROP_REQUIRE_AUTH: 'true' });
    const res = await jsonRequest('/api/sites/any/versions/list', 'POST', { config: baseConfig }, env);
    expect(res.status).toBe(401);
    const previews = await jsonRequest('/api/sites/any/previews/list', 'POST', { config: baseConfig }, env);
    expect(previews.status).toBe(401);
  });
});

describe('preview deployments', () => {
  test('deployPreview writes files, env.js and metadata, and cleans stale files', async () => {
    const preview = await deployPreview(baseConfig, {
      slug: 'site-p',
      previewId: 'PR 12!',
      files: [
        { path: 'index.html', data: enc.encode('<html>preview</html>') },
        { path: 'old.js', data: enc.encode('old') },
      ],
      env: { FOO: 'bar' },
      branch: 'feature/x',
      prNumber: 12,
      commitSha: 'deadbeef',
    });
    expect(preview.id).toBe('pr-12');
    expect(preview.slug).toBe('site-p');
    expect(preview.prNumber).toBe(12);
    expect(preview.branch).toBe('feature/x');
    expect(preview.commitSha).toBe('deadbeef');
    expect(preview.publicUrl).toBe(
      `${baseConfig.publicBaseUrl}/sites/site-p/previews/pr-12/index.html`
    );
    expect(mock.getObject('sites/site-p/previews/pr-12/index.html')).toBeTruthy();
    expect(mock.getObject('sites/site-p/previews/pr-12/env.js')).toBeTruthy();
    expect(mock.getObject('sites/site-p/previews/pr-12/old.js')).toBeTruthy();
    const meta = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/site-p/previews/pr-12/_shipdrop_preview.json')!.body)
    );
    expect(meta.id).toBe('pr-12');
    expect(meta.prNumber).toBe(12);

    const updated = await deployPreview(baseConfig, {
      slug: 'site-p',
      previewId: 'pr-12',
      files: [{ path: 'index.html', data: enc.encode('<html>updated</html>') }],
      env: {},
      branch: 'feature/x',
    });
    expect(updated.createdAt).toBe(preview.createdAt);
    expect(updated.updatedAt).toBeTruthy();
    expect(mock.getObject('sites/site-p/previews/pr-12/old.js')).toBeUndefined();
    expect(mock.getObject('sites/site-p/previews/pr-12/env.js')).toBeTruthy();
  });

  test('listPreviews scans and sorts newest-first, deletePreview removes all objects', async () => {
    await deployPreview(baseConfig, {
      slug: 'site-l',
      previewId: 'pr-1',
      files: [{ path: 'index.html', data: enc.encode('one') }],
      env: {},
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await deployPreview(baseConfig, {
      slug: 'site-l',
      previewId: 'pr-2',
      files: [{ path: 'index.html', data: enc.encode('two') }],
      env: {},
      prNumber: 2,
    });
    const previews = await listPreviews(baseConfig, 'site-l');
    expect(previews.map((p) => p.id)).toEqual(['pr-2', 'pr-1']);
    expect(previews[0].prNumber).toBe(2);

    const deleted = await deletePreview(baseConfig, 'site-l', 'pr-1');
    expect(deleted.ok).toBe(true);
    expect(deleted.deletedCount).toBeGreaterThanOrEqual(2);
    expect(mock.listKeys().some((k) => k.startsWith('sites/site-l/previews/pr-1/'))).toBe(false);
    expect(await listPreviews(baseConfig, 'site-l')).toHaveLength(1);
  });

  test('preview API endpoints upload, list and delete (plus POST delete alias)', async () => {
    const upload = await previewForm(
      'api-prev',
      { previewId: 'pr-9', branch: 'feat', prNumber: '9', commitSha: 'abc' },
      [
        { path: 'index.html', data: '<html>preview</html>' },
        { path: 'app.js', data: 'app()' },
      ]
    );
    expect(upload.status).toBe(200);
    const uploadData = (await upload.json()) as {
      ok: boolean;
      id: string;
      prNumber: number;
      fileCount: number;
    };
    expect(uploadData.ok).toBe(true);
    expect(uploadData.id).toBe('pr-9');
    expect(uploadData.prNumber).toBe(9);
    expect(uploadData.fileCount).toBe(3);

    const list = await jsonRequest('/api/sites/api-prev/previews/list', 'POST', { config: baseConfig });
    expect(list.status).toBe(200);
    const listData = (await list.json()) as { previews: Array<{ id: string }> };
    expect(listData.previews.map((p) => p.id)).toEqual(['pr-9']);

    const del = await jsonRequest('/api/sites/api-prev/previews/pr-9/delete', 'POST', {
      config: baseConfig,
    });
    expect(del.status).toBe(200);
    expect(((await del.json()) as { previewId: string }).previewId).toBe('pr-9');

    const upload2 = await previewForm(
      'api-prev',
      { previewId: 'pr-10' },
      [{ path: 'index.html', data: '<html>two</html>' }]
    );
    expect(upload2.status).toBe(200);
    const del2 = await createApp().request('/api/sites/api-prev/previews/pr-10', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: baseConfig }),
    });
    expect(del2.status).toBe(200);
  });
});

describe('renameSite with versions and previews', () => {
  test('moves version and preview objects and updates publicUrl in manifest and preview metadata', async () => {
    await deploy('old-name', '<html>old</html>');
    await deployPreview(baseConfig, {
      slug: 'old-name',
      previewId: 'pr-1',
      files: [{ path: 'index.html', data: enc.encode('<html>prev</html>') }],
      env: {},
    });

    const res = await renameSite(baseConfig, 'old-name', 'new-name');
    expect(res.ok).toBe(true);
    expect(mock.listKeys().some((k) => k.startsWith('sites/old-name/'))).toBe(false);
    expect(mock.getObject('sites/new-name/versions/v1/index.html')).toBeTruthy();
    expect(mock.getObject('sites/new-name/previews/pr-1/index.html')).toBeTruthy();

    const manifest = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/new-name/_shipdrop.json')!.body)
    );
    expect(manifest.slug).toBe('new-name');
    expect(manifest.versions[0].publicUrl).toContain('/sites/new-name/versions/v1/index.html');
    expect(manifest.versions[0].publicUrl).not.toContain('old-name');

    const previewMeta = JSON.parse(
      new TextDecoder().decode(mock.getObject('sites/new-name/previews/pr-1/_shipdrop_preview.json')!.body)
    );
    expect(previewMeta.slug).toBe('new-name');
    expect(previewMeta.publicUrl).toContain('/sites/new-name/previews/pr-1/index.html');
  });
});

describe('public version and preview preview routing', () => {
  test('GET /sites/:slug/versions/:id redirects and serves rewritten HTML publicly', async () => {
    const app = createApp();
    await deploy('proxy-site', '<html><head><script src="/assets/app.js"></script></head><body>V1</body></html>', [
      { path: 'assets/app.js', data: 'console.log(1)' },
    ]);
    await deploy('proxy-site', '<html><head><script src="/assets/app.js"></script></head><body>V2</body></html>', [
      { path: 'assets/app.js', data: 'console.log(2)' },
    ]);
    const env = makeEnv({ SHIPDROP_REQUIRE_AUTH: 'true' });

    const redirect = await app.request('/sites/proxy-site/versions/v1', undefined, env);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe('/sites/proxy-site/versions/v1/');

    const root = await app.request('/sites/proxy-site/versions/v1/', undefined, env);
    expect(root.status).toBe(200);
    expect(root.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await root.text();
    expect(html).toContain('V1');
    expect(html).toContain('src="/sites/proxy-site/versions/v1/assets/app.js"');

    const asset = await app.request('/sites/proxy-site/versions/v1/assets/app.js', undefined, env);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('console.log(1)');

    const spa = await app.request('/sites/proxy-site/versions/v2/dashboard/settings', undefined, env);
    expect(spa.status).toBe(200);
    const spaHtml = await spa.text();
    expect(spaHtml).toContain('V2');
    expect(spaHtml).toContain('src="/sites/proxy-site/versions/v2/assets/app.js"');

    const missing = await app.request('/sites/proxy-site/versions/v1/missing.js', undefined, env);
    expect(missing.status).toBe(404);

    const head = await app.request('/sites/proxy-site/versions/v1/', { method: 'HEAD' }, env);
    expect(head.status).toBe(200);
  });

  test('GET /sites/:slug/previews/:id redirects and serves rewritten HTML publicly', async () => {
    const app = createApp();
    await deployPreview(baseConfig, {
      slug: 'proxy-prev',
      previewId: 'pr-7',
      files: [
        { path: 'index.html', data: enc.encode('<html><head><link href="/style.css" rel="stylesheet"></head><body>PREVIEW</body></html>') },
        { path: 'style.css', data: enc.encode('body{}') },
      ],
      env: {},
    });
    const env = makeEnv({ SHIPDROP_REQUIRE_AUTH: 'true' });

    const redirect = await app.request('/sites/proxy-prev/previews/pr-7', undefined, env);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe('/sites/proxy-prev/previews/pr-7/');

    const root = await app.request('/sites/proxy-prev/previews/pr-7/', undefined, env);
    expect(root.status).toBe(200);
    const html = await root.text();
    expect(html).toContain('PREVIEW');
    expect(html).toContain('href="/sites/proxy-prev/previews/pr-7/style.css"');

    const css = await app.request('/sites/proxy-prev/previews/pr-7/style.css', undefined, env);
    expect(css.status).toBe(200);
    expect(await css.text()).toBe('body{}');

    const spa = await app.request('/sites/proxy-prev/previews/pr-7/some/route', undefined, env);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('PREVIEW');

    const badId = await app.request('/sites/proxy-prev/previews/bad..id/', undefined, env);
    expect(badId.status).toBe(400);
  });
});
