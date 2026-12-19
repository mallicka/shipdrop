import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../src/app';
import type { RuntimeEnv } from '../src/lib/env';
import { handleSiteProxy, rewriteHtmlForSitePrefix } from '../src/lib/site-proxy';

interface UpstreamObject {
  body: string;
  contentType: string;
  cacheControl?: string;
}

let upstream: ReturnType<typeof Bun.serve>;
let upstreamBase: string;
const objects = new Map<string, UpstreamObject>();

function makeEnv(overrides: Partial<RuntimeEnv> = {}): RuntimeEnv {
  return {
    NODE_ENV: 'test',
    SHIPDROP_REQUIRE_AUTH: 'true',
    BETTER_AUTH_SECRET: 'test-secret-for-shipdrop-proxy-at-least-32-chars-123456',
    BETTER_AUTH_URL: 'http://localhost',
    SHIPDROP_PUBLIC_BASE_URL: upstreamBase,
    ...overrides,
  };
}

const SAMPLE_HTML = `<!DOCTYPE html>
<html>
<head>
  <link rel="stylesheet" href="/assets/index-abc.css" />
  <link rel="icon" href="/vite.svg" />
</head>
<body>
  <a href="/sites/demo/already.html">already</a>
  <a href="https://example.com/abs">abs</a>
  <a href="//cdn.example.com/lib.js">proto</a>
  <a href="./rel.js">rel</a>
  <script type="module" src="/assets/index-abc.js"></script>
  <script src="/env.js"></script>
</body>
</html>`;

beforeAll(() => {
  objects.set('sites/demo/index.html', {
    body: SAMPLE_HTML,
    contentType: 'text/html; charset=utf-8',
    cacheControl: 'no-cache',
  });
  objects.set('sites/demo/assets/app.js', {
    body: 'console.log("hello");',
    contentType: 'text/javascript; charset=utf-8',
    cacheControl: 'public, max-age=31536000, immutable',
  });
  objects.set('sites/demo/assets/index-abc.css', {
    body: 'body{margin:0}',
    contentType: 'text/css; charset=utf-8',
  });

  upstream = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const url = new URL(req.url);
      const obj = objects.get(url.pathname.replace(/^\/+/, ''));
      if (!obj) return new Response('Not found', { status: 404 });
      const headers: Record<string, string> = { 'content-type': obj.contentType };
      if (obj.cacheControl) headers['cache-control'] = obj.cacheControl;
      return new Response(req.method === 'HEAD' ? null : obj.body, { status: 200, headers });
    },
  });
  upstreamBase = `http://127.0.0.1:${upstream.port}`;
});

afterAll(() => {
  upstream.stop(true);
});

describe('rewriteHtmlForSitePrefix', () => {
  test('rewrites root-relative src, href, action and poster attributes for double and single quotes', () => {
    const html = [
      '<script src="/assets/index.js"></script>',
      "<link href='/assets/index.css' rel='stylesheet'>",
      "<script src='/env.js'></script>",
      '<form action="/submit"></form>',
      '<video poster="/poster.jpg"></video>',
    ].join('\n');
    const out = rewriteHtmlForSitePrefix(html, 'my-site');
    expect(out).toContain('src="/sites/my-site/assets/index.js"');
    expect(out).toContain("href='/sites/my-site/assets/index.css'");
    expect(out).toContain("src='/sites/my-site/env.js'");
    expect(out).toContain('action="/sites/my-site/submit"');
    expect(out).toContain('poster="/sites/my-site/poster.jpg"');
  });

  test('leaves absolute, protocol-relative, relative, hash, data and already-prefixed URLs untouched', () => {
    const html = [
      '<script src="https://cdn.example.com/a.js"></script>',
      '<script src="//cdn.example.com/b.js"></script>',
      '<script src="./rel.js"></script>',
      '<script src="../up.js"></script>',
      '<a href="#section">hash</a>',
      '<img src="data:image/png;base64,AAAA">',
      '<script src="/sites/my-site/assets/already.js"></script>',
      '<link href="/sites/my-site/" rel="stylesheet">',
    ].join('\n');
    expect(rewriteHtmlForSitePrefix(html, 'my-site')).toBe(html);
  });

  test('rewrites root-relative paths only once', () => {
    const out = rewriteHtmlForSitePrefix('<script src="/env.js"></script>', 'demo');
    expect(out).toBe('<script src="/sites/demo/env.js"></script>');
    expect(rewriteHtmlForSitePrefix(out, 'demo')).toBe(out);
  });
});

describe('GET /sites/:slug routing', () => {
  test('GET /sites/:slug redirects to /sites/:slug/ while preserving query string', async () => {
    const app = createApp();
    const res = await app.request('/sites/demo?foo=bar&baz=1', undefined, makeEnv());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/sites/demo/?foo=bar&baz=1');
  });

  test('GET /sites/:slug?redirect=1 redirects to the public base index.html', async () => {
    const app = createApp();
    const res = await app.request('/sites/demo?redirect=1', undefined, makeEnv());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${upstreamBase}/sites/demo/index.html`);
  });

  test('SHIPDROP_SITE_ROUTING_MODE=redirect redirects site paths to the public base', async () => {
    const app = createApp();
    const env = makeEnv({ SHIPDROP_SITE_ROUTING_MODE: 'redirect' });

    const exact = await app.request('/sites/demo', undefined, env);
    expect(exact.status).toBe(302);
    expect(exact.headers.get('location')).toBe(`${upstreamBase}/sites/demo/index.html`);

    const root = await app.request('/sites/demo/', undefined, env);
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe(`${upstreamBase}/sites/demo/index.html`);

    const deep = await app.request('/sites/demo/assets/app.js?v=1', undefined, env);
    expect(deep.status).toBe(302);
    expect(deep.headers.get('location')).toBe(`${upstreamBase}/sites/demo/assets/app.js?v=1`);
  });

  test('GET /sites/:slug/ serves rewritten index.html publicly even when auth is required', async () => {
    const app = createApp();
    const res = await app.request('/sites/demo/', undefined, makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    const html = await res.text();
    expect(html).toContain('src="/sites/demo/assets/index-abc.js"');
    expect(html).toContain('href="/sites/demo/assets/index-abc.css"');
    expect(html).toContain('href="/sites/demo/vite.svg"');
    expect(html).toContain('src="/sites/demo/env.js"');
    expect(html).toContain('href="/sites/demo/already.html"');
    expect(html).toContain('href="https://example.com/abs"');
    expect(html).toContain('href="//cdn.example.com/lib.js"');
    expect(html).toContain('href="./rel.js"');
  });

  test('HEAD /sites/:slug/ is public and returns HTML headers', async () => {
    const app = createApp();
    const res = await app.request('/sites/demo/', { method: 'HEAD' }, makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
  });

  test('extensionless React/Vite routes fall back to index.html with 200 OK', async () => {
    const app = createApp();
    for (const path of [
      '/sites/demo/dashboard',
      '/sites/demo/dashboard/settings',
      '/sites/demo/users/123',
    ]) {
      const res = await app.request(path, undefined, makeEnv());
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      const html = await res.text();
      expect(html).toContain('src="/sites/demo/assets/index-abc.js"');
    }
  });

  test('missing static asset returns 404 and never HTML', async () => {
    const app = createApp();
    for (const path of [
      '/sites/demo/assets/missing.js',
      '/sites/demo/assets/missing.css',
      '/sites/demo/logo.png',
      '/sites/demo/data.json',
    ]) {
      const res = await app.request(path, undefined, makeEnv());
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type') ?? '').not.toContain('text/html');
    }
  });

  test('proxies static assets with upstream Content-Type and Cache-Control', async () => {
    const app = createApp();
    const res = await app.request('/sites/demo/assets/app.js', undefined, makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await res.text()).toBe('console.log("hello");');

    const css = await app.request('/sites/demo/assets/index-abc.css', undefined, makeEnv());
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(css.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  test('missing site and missing index.html return 404', async () => {
    const app = createApp();
    const root = await app.request('/sites/unknown/', undefined, makeEnv());
    expect(root.status).toBe(404);
    const route = await app.request('/sites/unknown/dashboard', undefined, makeEnv());
    expect(route.status).toBe(404);
  });

  test('returns 503 when SHIPDROP_PUBLIC_BASE_URL is not configured', async () => {
    const app = createApp();
    const res = await app.request(
      '/sites/demo/',
      undefined,
      makeEnv({ SHIPDROP_PUBLIC_BASE_URL: undefined })
    );
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('SHIPDROP_PUBLIC_BASE_URL');
  });

  test('rejects invalid slugs, traversal and null bytes', async () => {
    const app = createApp();
    const env = makeEnv();
    const badSlug = await app.request('/sites/Bad_Slug/', undefined, env);
    expect(badSlug.status).toBe(400);

    const traversal = await handleSiteProxy(
      new Request('http://localhost/sites/demo/%2e%2e/secret.js'),
      env
    );
    expect(traversal.status).toBe(400);

    const nullByte = await handleSiteProxy(
      new Request('http://localhost/sites/demo/index%00.html'),
      env
    );
    expect(nullByte.status).toBe(400);
  });

  test('handleSiteProxy accepts an injected fetch implementation', async () => {
    let calledWith = '';
    const fakeFetch = (async (input: RequestInfo | URL) => {
      calledWith = String(input);
      if (String(input).endsWith('/sites/demo/index.html')) {
        return new Response('<html><script src="/env.js"></script></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('missing', { status: 404 });
    }) as typeof fetch;

    const res = await handleSiteProxy(
      new Request('http://localhost/sites/demo/settings'),
      makeEnv({ SHIPDROP_PUBLIC_BASE_URL: 'https://sites.example.com/' }),
      fakeFetch
    );
    expect(res.status).toBe(200);
    expect(calledWith).toBe('https://sites.example.com/sites/demo/index.html');
    expect(await res.text()).toContain('src="/sites/demo/env.js"');
  });
});

describe('GET /api/auth/status publicSitesEnabled', () => {
  test('is true when SHIPDROP_PUBLIC_BASE_URL is configured', async () => {
    const app = createApp();
    const res = await app.request('/api/auth/status', undefined, makeEnv());
    expect(res.status).toBe(200);
    const data = (await res.json()) as { publicSitesEnabled: boolean };
    expect(data.publicSitesEnabled).toBe(true);
  });

  test('is false when SHIPDROP_PUBLIC_BASE_URL is missing or blank', async () => {
    const app = createApp();
    for (const value of [undefined, '', '   ']) {
      const res = await app.request(
        '/api/auth/status',
        undefined,
        makeEnv({ SHIPDROP_PUBLIC_BASE_URL: value })
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as { publicSitesEnabled: boolean };
      expect(data.publicSitesEnabled).toBe(false);
    }
  });
});
