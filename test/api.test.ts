import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import app from '../src/app';
import {
  computePublicUrl,
  ensureIndexHtmlUrl,
  normalizeStorageConfig,
  stripTrailingBucketSegment,
} from '../src/lib/s3';
import type { StorageConfig } from '../src/lib/types';
import { startMockS3, type MockS3Server } from './mock-s3';

let mock: MockS3Server;
let baseConfig: StorageConfig;

const enc = new TextEncoder();

function jsonRequest(path: string, body: unknown): Promise<Response> {
  return Promise.resolve(
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
}

function formRequest(fields: {
  config?: unknown;
  slug?: string;
  env?: unknown;
  files: Array<{ name: string; path?: string; data: string | Uint8Array; type?: string }>;
  paths?: string[];
}): Promise<Response> {
  const form = new FormData();
  form.append('config', JSON.stringify(fields.config ?? baseConfig));
  if (fields.slug !== undefined) form.append('slug', fields.slug);
  if (fields.env !== undefined) {
    form.append('env', typeof fields.env === 'string' ? fields.env : JSON.stringify(fields.env));
  }
  const paths =
    fields.paths ?? fields.files.map((f) => f.path ?? f.name);
  form.append('paths', JSON.stringify(paths));
  for (const file of fields.files) {
    const bytes =
      typeof file.data === 'string' ? enc.encode(file.data) : file.data;
    const blob = new File([bytes], file.name, {
      type: file.type ?? 'application/octet-stream',
    });
    form.append('files', blob, file.name);
  }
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
    publicBaseUrl: 'http://localhost:9000/shipdrop',
  };
});

afterAll(() => {
  mock.stop();
});

describe('public URL calculation', () => {
  test('uses publicBaseUrl when set, stripping trailing slashes', () => {
    expect(
      computePublicUrl(
        { ...baseConfig, publicBaseUrl: 'https://cdn.example.com///' },
        'my-site'
      )
    ).toBe('https://cdn.example.com/sites/my-site/index.html');
  });

  test('uses endpoint path-style URL when no publicBaseUrl', () => {
    expect(
      computePublicUrl(
        { ...baseConfig, publicBaseUrl: undefined, endpoint: 'http://localhost:9000/' },
        'my-site'
      )
    ).toBe('http://localhost:9000/shipdrop/sites/my-site/index.html');
  });

  test('uses virtual-host AWS URL when no endpoint or publicBaseUrl', () => {
    expect(
      computePublicUrl(
        {
          region: 'eu-west-1',
          bucket: 'my-bucket',
          accessKeyId: 'a',
          secretAccessKey: 'b',
        },
        'my-site'
      )
    ).toBe('https://my-bucket.s3.eu-west-1.amazonaws.com/sites/my-site/index.html');
  });

  test('falls back to AWS URL when endpoint set but forcePathStyle is false', () => {
    expect(
      computePublicUrl(
        {
          endpoint: 'https://s3.amazonaws.com',
          region: 'us-east-1',
          bucket: 'my-bucket',
          accessKeyId: 'a',
          secretAccessKey: 'b',
          forcePathStyle: false,
        },
        'my-site'
      )
    ).toBe('https://my-bucket.s3.us-east-1.amazonaws.com/sites/my-site/index.html');
  });
});

describe('R2 endpoint and public URL normalization', () => {
  const r2: StorageConfig = {
    endpoint: 'https://2e5e9318952e9fe24fa050f092ff7c84.r2.cloudflarestorage.com/amallick-sampatti-shipdrop',
    region: 'auto',
    bucket: 'amallick-sampatti-shipdrop',
    accessKeyId: 'a',
    secretAccessKey: 'b',
    forcePathStyle: true,
  };

  test('strips a trailing /<bucket> copied from the R2 dashboard endpoint', () => {
    expect(stripTrailingBucketSegment(r2.endpoint!, r2.bucket)).toBe(
      'https://2e5e9318952e9fe24fa050f092ff7c84.r2.cloudflarestorage.com'
    );
    expect(
      stripTrailingBucketSegment(r2.endpoint! + '/', r2.bucket)
    ).toBe('https://2e5e9318952e9fe24fa050f092ff7c84.r2.cloudflarestorage.com');
  });

  test('leaves endpoints without a trailing bucket segment unchanged', () => {
    expect(stripTrailingBucketSegment('http://localhost:9000', 'shipdrop')).toBe('http://localhost:9000');
    expect(stripTrailingBucketSegment('http://localhost:9000/other', 'shipdrop')).toBe('http://localhost:9000/other');
    expect(stripTrailingBucketSegment('http://localhost:9000/shipdrop-extra', 'shipdrop')).toBe(
      'http://localhost:9000/shipdrop-extra'
    );
  });

  test('strips /<bucket> from r2.dev public base URLs but keeps MinIO path-style bucket paths', () => {
    const n = normalizeStorageConfig({
      ...r2,
      publicBaseUrl: 'https://pub-72e439d0aedd4aa996c7cd1aa029947c.r2.dev/amallick-sampatti-shipdrop/',
    });
    expect(n.endpoint).toBe('https://2e5e9318952e9fe24fa050f092ff7c84.r2.cloudflarestorage.com');
    expect(n.publicBaseUrl).toBe('https://pub-72e439d0aedd4aa996c7cd1aa029947c.r2.dev');
    const minio = normalizeStorageConfig({ ...baseConfig, publicBaseUrl: 'http://localhost:9000/shipdrop' });
    expect(minio.publicBaseUrl).toBe('http://localhost:9000/shipdrop');
  });

  test('R2 public URL uses the stripped base and ends with index.html', () => {
    expect(
      computePublicUrl(
        { ...r2, publicBaseUrl: 'https://pub-72e439d0aedd4aa996c7cd1aa029947c.r2.dev/amallick-sampatti-shipdrop' },
        'vivid-harbor-4797'
      )
    ).toBe('https://pub-72e439d0aedd4aa996c7cd1aa029947c.r2.dev/sites/vivid-harbor-4797/index.html');
    expect(computePublicUrl({ ...r2, publicBaseUrl: undefined }, 'vivid-harbor-4797')).toBe(
      'https://2e5e9318952e9fe24fa050f092ff7c84.r2.cloudflarestorage.com/amallick-sampatti-shipdrop/sites/vivid-harbor-4797/index.html'
    );
  });

  test('ensureIndexHtmlUrl upgrades legacy directory URLs and keeps existing index.html', () => {
    expect(ensureIndexHtmlUrl('https://pub-x.r2.dev/sites/a/')).toBe('https://pub-x.r2.dev/sites/a/index.html');
    expect(ensureIndexHtmlUrl('https://pub-x.r2.dev/sites/a')).toBe('https://pub-x.r2.dev/sites/a/index.html');
    expect(ensureIndexHtmlUrl('https://pub-x.r2.dev/sites/a/index.html')).toBe('https://pub-x.r2.dev/sites/a/index.html');
  });

  test('deploying with an R2 endpoint that includes /<bucket> writes keys without a duplicated bucket prefix', async () => {
    const form = new FormData();
    form.append('config', JSON.stringify({ ...baseConfig, endpoint: baseConfig.endpoint + '/shipdrop' }));
    form.append('slug', 'r2-strip');
    form.append('files', new Blob(['<html><head></head><body>r2</body></html>']), 'index.html');
    const res = await app.request('/api/deploy', { method: 'POST', body: form });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { publicUrl: string };
    expect(data.publicUrl).toBe('http://localhost:9000/shipdrop/sites/r2-strip/index.html');
    expect(mock.getObject('sites/r2-strip/index.html')).toBeTruthy();
    expect(mock.listKeys().some((k) => k.startsWith('shipdrop/'))).toBe(false);
  });
});

describe('GET / and /health', () => {
  test('GET / serves the ShipDrop UI', async () => {
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('ShipDrop');
    expect(html).toContain('shipdrop-db');
    expect(html).toContain('Local MinIO Preset');
    expect(html).toContain('webkitdirectory');
  });

  test('GET /health returns ok JSON', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      service: string;
      timestamp: string;
    };
    expect(data.ok).toBe(true);
    expect(data.service).toBe('shipdrop');
    expect(typeof data.timestamp).toBe('string');
    expect(Number.isNaN(Date.parse(data.timestamp))).toBe(false);
  });

  test('unknown route returns 404 JSON', async () => {
    const res = await app.request('/does-not-exist');
    expect(res.status).toBe(404);
    const data = (await res.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
  });
});

describe('POST /api/test-connection', () => {
  test('returns ok for a valid config', async () => {
    const res = await jsonRequest('/api/test-connection', { config: baseConfig });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; bucket: string; endpoint: string };
    expect(data.ok).toBe(true);
    expect(data.bucket).toBe('shipdrop');
    expect(data.endpoint).toBe(mock.endpoint);
  });

  test('returns 400 for missing config fields', async () => {
    const res = await jsonRequest('/api/test-connection', {
      config: { ...baseConfig, bucket: '' },
    });
    expect(res.status).toBe(400);
    const data = (await res.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.error).toContain('bucket');
  });

  test('returns 400 for invalid JSON body', async () => {
    const res = await app.request('/api/test-connection', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
  });

  test('returns 502 with clean error for a missing bucket', async () => {
    const res = await jsonRequest('/api/test-connection', {
      config: { ...baseConfig, bucket: 'missing-bucket' },
    });
    expect(res.status).toBe(502);
    const data = (await res.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.error.length).toBeGreaterThan(0);
  });
});

describe('POST /api/deploy', () => {
  test('deploys a single HTML file with env injection and manifest', async () => {
    const html = '<!DOCTYPE html><html><head><title>Demo</title></head><body><h1>Demo</h1></body></html>';
    const res = await formRequest({
      slug: 'demo',
      env: { API_URL: 'https://api.example.com', EVIL: '</script><script>alert(1)</script>' },
      files: [{ name: 'about.html', path: 'about.html', data: html, type: 'text/html' }],
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      slug: string;
      publicUrl: string;
      fileCount: number;
      totalBytes: number;
      envKeys: string[];
      createdAt: string;
    };
    expect(data.ok).toBe(true);
    expect(data.slug).toBe('demo');
    expect(data.publicUrl).toBe('http://localhost:9000/shipdrop/sites/demo/index.html');
    expect(data.fileCount).toBe(2);
    expect(data.totalBytes).toBeGreaterThan(0);
    expect(data.envKeys.sort()).toEqual(['API_URL', 'EVIL']);
    expect(Number.isNaN(Date.parse(data.createdAt))).toBe(false);

    const keys = mock.listKeys();
    expect(keys).toContain('sites/demo/index.html');
    expect(keys).toContain('sites/demo/env.js');
    expect(keys).toContain('sites/demo/_shipdrop.json');
    expect(keys).not.toContain('sites/demo/about.html');

    const index = mock.getObject('sites/demo/index.html')!;
    const indexHtml = new TextDecoder().decode(index.body);
    expect(indexHtml).toContain('window.__ENV__');
    expect(indexHtml).toContain('"API_URL":"https://api.example.com"');
    expect(indexHtml).not.toContain('</script><script>alert(1)');
    expect(indexHtml).toContain('\\u003c/script\\u003e');
    expect(index.contentType).toContain('text/html');
    expect(index.cacheControl).toBe('no-cache');

    const envJs = mock.getObject('sites/demo/env.js')!;
    const envJsText = new TextDecoder().decode(envJs.body);
    expect(envJsText.startsWith('window.__ENV__ = Object.assign(window.__ENV__ || {}, ')).toBe(true);
    expect(envJs.contentType).toContain('text/javascript');
    expect(envJs.cacheControl).toBe('no-cache');

    const manifestObj = mock.getObject('sites/demo/_shipdrop.json')!;
    const manifest = JSON.parse(new TextDecoder().decode(manifestObj.body));
    expect(manifest.slug).toBe('demo');
    expect(manifest.fileCount).toBe(2);
    expect(manifest.totalBytes).toBe(data.totalBytes);
    expect(manifest.envKeys.sort()).toEqual(['API_URL', 'EVIL']);
    expect(manifest.publicUrl).toBe(data.publicUrl);
    expect(manifest.createdAt).toBe(data.createdAt);
    expect(manifestObj.contentType).toContain('application/json');
    expect(manifestObj.cacheControl).toBe('no-cache');
  });

  test('deploys a folder, strips the root prefix, renames the single HTML file, and sets cache headers', async () => {
    const res = await formRequest({
      slug: 'Folder Site!!',
      env: { MODE: 'prod' },
      files: [
        { name: 'home.html', path: 'myfolder/home.html', data: '<html><head></head><body>Folder</body></html>' },
        { name: 'app.js', path: 'myfolder/app.js', data: 'console.log(1)' },
        { name: 'site.css', path: 'myfolder/css/site.css', data: 'body{color:red}' },
      ],
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { slug: string; fileCount: number };
    expect(data.slug).toBe('folder-site');
    expect(data.fileCount).toBe(4);

    const keys = mock.listKeys().filter((k) => k.startsWith('sites/folder-site/'));
    expect(keys).toEqual([
      'sites/folder-site/_shipdrop.json',
      'sites/folder-site/app.js',
      'sites/folder-site/css/site.css',
      'sites/folder-site/env.js',
      'sites/folder-site/index.html',
      'sites/folder-site/versions/v1/app.js',
      'sites/folder-site/versions/v1/css/site.css',
      'sites/folder-site/versions/v1/env.js',
      'sites/folder-site/versions/v1/index.html',
    ]);
    const js = mock.getObject('sites/folder-site/app.js')!;
    expect(js.contentType).toContain('text/javascript');
    expect(js.cacheControl).toBe('public, max-age=31536000, immutable');
    const css = mock.getObject('sites/folder-site/css/site.css')!;
    expect(css.contentType).toContain('text/css');
    expect(css.cacheControl).toBe('public, max-age=31536000, immutable');
    const index = mock.getObject('sites/folder-site/index.html')!;
    expect(index.cacheControl).toBe('no-cache');
    expect(new TextDecoder().decode(index.body)).toContain('"MODE":"prod"');
  });

  test('deploys a zip archive, ignoring __MACOSX and .DS_Store', async () => {
    const zip = zipSync({
      'site/index.html': strToU8('<html><head></head><body>Zip site</body></html>'),
      'site/assets/main.css': strToU8('h1{}'),
      'site/__MACOSX/._index.html': strToU8('junk'),
      'site/.DS_Store': strToU8('junk'),
    });
    const res = await formRequest({
      slug: 'zip-site',
      env: {},
      files: [{ name: 'site.zip', path: 'site.zip', data: zip }],
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { slug: string; fileCount: number };
    expect(data.slug).toBe('zip-site');
    expect(data.fileCount).toBe(3);
    const keys = mock.listKeys().filter((k) => k.startsWith('sites/zip-site/'));
    expect(keys).toEqual([
      'sites/zip-site/_shipdrop.json',
      'sites/zip-site/assets/main.css',
      'sites/zip-site/env.js',
      'sites/zip-site/index.html',
      'sites/zip-site/versions/v1/assets/main.css',
      'sites/zip-site/versions/v1/env.js',
      'sites/zip-site/versions/v1/index.html',
    ]);
  });

  test('auto-generates a readable slug when omitted', async () => {
    const res = await formRequest({
      files: [{ name: 'index.html', data: '<html><head></head><body>Auto</body></html>' }],
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { slug: string; publicUrl: string };
    expect(data.slug).toMatch(/^[a-z]+-[a-z]+-\d{4}$/);
    expect(data.publicUrl).toBe(
      `http://localhost:9000/shipdrop/sites/${data.slug}/index.html`
    );
  });

  test('rejects path traversal, absolute paths and null bytes', async () => {
    const traversal = await formRequest({
      slug: 'bad',
      files: [{ name: 'secret.txt', path: '../secret.txt', data: 'nope' }],
    });
    expect(traversal.status).toBe(400);
    const traversalData = (await traversal.json()) as { ok: boolean; error: string };
    expect(traversalData.ok).toBe(false);
    expect(traversalData.error.toLowerCase()).toContain('traversal');

    const absolute = await formRequest({
      slug: 'bad',
      files: [{ name: 'passwd', path: '/etc/passwd', data: 'nope' }],
    });
    expect(absolute.status).toBe(400);

    const nullByte = await formRequest({
      slug: 'bad',
      files: [{ name: 'x.txt', path: 'bad\u0000name.txt', data: 'nope' }],
    });
    expect(nullByte.status).toBe(400);
  });

  test('rejects missing files, invalid config, invalid env and invalid slug', async () => {
    const noFiles = await formRequest({ slug: 'empty', files: [] });
    expect(noFiles.status).toBe(400);

    const badConfig = await formRequest({
      config: { ...baseConfig, region: '' },
      files: [{ name: 'index.html', data: '<html></html>' }],
    });
    expect(badConfig.status).toBe(400);

    const badEnv = await formRequest({
      slug: 'env-bad',
      env: '{not-json',
      files: [{ name: 'index.html', data: '<html></html>' }],
    });
    expect(badEnv.status).toBe(400);

    const badSlug = await formRequest({
      slug: '***',
      files: [{ name: 'index.html', data: '<html></html>' }],
    });
    expect(badSlug.status).toBe(400);
  });
});

describe('POST /api/sites and delete', () => {
  test('lists sites newest first and falls back gracefully without manifests', async () => {
    // Ensure at least two sites exist with distinct times.
    await formRequest({
      slug: 'list-old',
      files: [{ name: 'index.html', data: '<html><head></head><body>old</body></html>' }],
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await formRequest({
      slug: 'list-new',
      env: { A: '1' },
      files: [{ name: 'index.html', data: '<html><head></head><body>new</body></html>' }],
    });

    // A site without a manifest should still appear via fallback.
    mock.putObject('sites/manual-site/index.html', '<html>manual</html>', 'text/html');
    // A site with an invalid manifest should also fall back.
    mock.putObject('sites/broken-manifest/index.html', '<html>broken</html>', 'text/html');
    mock.putObject('sites/broken-manifest/_shipdrop.json', 'not-json', 'application/json');

    const res = await jsonRequest('/api/sites', { config: baseConfig });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      sites: Array<{
        slug: string;
        fileCount: number;
        envKeys: string[];
        totalBytes: number;
        publicUrl: string;
        createdAt: string;
      }>;
    };
    expect(data.ok).toBe(true);
    const slugs = data.sites.map((s) => s.slug);
    expect(slugs).toContain('list-old');
    expect(slugs).toContain('list-new');
    expect(slugs).toContain('demo');
    expect(slugs).toContain('manual-site');
    expect(slugs).toContain('broken-manifest');

    const newIndex = slugs.indexOf('list-new');
    const oldIndex = slugs.indexOf('list-old');
    expect(newIndex).toBeGreaterThan(-1);
    expect(oldIndex).toBeGreaterThan(-1);
    expect(newIndex).toBeLessThan(oldIndex);

    // Newest first ordering across the whole list.
    for (let i = 1; i < data.sites.length; i++) {
      const prev = Date.parse(data.sites[i - 1].createdAt);
      const curr = Date.parse(data.sites[i].createdAt);
      expect(prev).toBeGreaterThanOrEqual(curr);
    }

    const manual = data.sites.find((s) => s.slug === 'manual-site')!;
    expect(manual.envKeys).toEqual([]);
    expect(manual.fileCount).toBe(1);
    expect(manual.publicUrl).toBe(
      'http://localhost:9000/shipdrop/sites/manual-site/index.html'
    );

    const broken = data.sites.find((s) => s.slug === 'broken-manifest')!;
    expect(broken.envKeys).toEqual([]);
    expect(broken.publicUrl).toContain('/sites/broken-manifest/');

    const newSite = data.sites.find((s) => s.slug === 'list-new')!;
    expect(newSite.envKeys).toEqual(['A']);
    expect(newSite.fileCount).toBe(2);
  });

  test('returns 400 for invalid config', async () => {
    const res = await jsonRequest('/api/sites', {
      config: { ...baseConfig, accessKeyId: '' },
    });
    expect(res.status).toBe(400);
  });

  test('deletes all objects for a slug', async () => {
    const res = await jsonRequest('/api/sites/demo/delete', { config: baseConfig });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      slug: string;
      deletedCount: number;
    };
    expect(data.ok).toBe(true);
    expect(data.slug).toBe('demo');
    expect(data.deletedCount).toBe(5);
    expect(mock.listKeys().filter((k) => k.startsWith('sites/demo/'))).toEqual([]);

    const listRes = await jsonRequest('/api/sites', { config: baseConfig });
    const listData = (await listRes.json()) as { sites: Array<{ slug: string }> };
    expect(listData.sites.map((s) => s.slug)).not.toContain('demo');
  });

  test('deleting a non-existent site returns deletedCount 0', async () => {
    const res = await jsonRequest('/api/sites/no-such-site/delete', {
      config: baseConfig,
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { deletedCount: number };
    expect(data.deletedCount).toBe(0);
  });

  test('rejects invalid slugs on delete', async () => {
    const res = await jsonRequest('/api/sites/Bad_Slug/delete', {
      config: baseConfig,
    });
    expect(res.status).toBe(400);
  });
});
