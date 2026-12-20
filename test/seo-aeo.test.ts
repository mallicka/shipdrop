import { describe, expect, test } from 'bun:test';
import { createApp } from '../src/app';
import { injectSeoMetadata } from '../src/lib/seo';
import type { RuntimeEnv } from '../src/lib/env';

function makeEnv(overrides: Partial<RuntimeEnv> = {}): RuntimeEnv {
  return {
    NODE_ENV: 'production',
    SHIPDROP_REQUIRE_AUTH: 'true',
    VERCEL: '1',
    BETTER_AUTH_SECRET: 'seo-test-secret-1234567890-abcdefghijk',
    ALLOWED_EMAILS: 'owner@example.com',
    ...overrides,
  };
}

describe('injectSeoMetadata', () => {
  test('normalizes a trailing slash and injects complete SEO tags without duplicates', () => {
    const html = injectSeoMetadata(
      '<!doctype html><html><head><title>ShipDrop</title></head><body></body></html>',
      'https://shipdrop.example.com/'
    );
    expect(html).toContain('<link rel="canonical" href="https://shipdrop.example.com/" />');
    expect(html).toContain('property="og:url" content="https://shipdrop.example.com/"');
    expect(html).toContain('property="og:image" content="https://shipdrop.example.com/og-image.png"');
    expect(html).toContain('name="twitter:image" content="https://shipdrop.example.com/og-image.png"');
    expect(html).toContain('<meta name="theme-color" content="#060a10" />');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="any" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');

    const twice = injectSeoMetadata(html, 'https://shipdrop.example.com');
    expect(twice.match(/rel="canonical"/g)?.length).toBe(1);
    expect(twice.match(/name="description"/g)?.length).toBe(1);
  });

  test('emits valid JSON-LD with WebApplication and a five-question FAQPage', () => {
    const html = injectSeoMetadata('<html><head></head><body></body></html>', 'https://origin.test');
    const match = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    expect(match).not.toBeNull();
    const data = JSON.parse(match![1]) as { '@graph': Array<Record<string, unknown>> };
    const app = data['@graph'].find((item) => item['@type'] === 'WebApplication');
    const faq = data['@graph'].find((item) => item['@type'] === 'FAQPage');
    expect(app).toBeTruthy();
    expect(app!.name).toBe('ShipDrop');
    expect(app!.url).toBe('https://origin.test/');
    expect(app!.applicationCategory).toBe('DeveloperApplication');
    expect(Array.isArray(app!.featureList)).toBe(true);
    expect(faq).toBeTruthy();
    const questions = (faq!.mainEntity as Array<Record<string, unknown>>) || [];
    expect(questions).toHaveLength(5);
    expect(questions.map((q) => String(q.name))).toEqual([
      'What is ShipDrop?',
      'How does ShipDrop keep credentials private?',
      'Does ShipDrop support versioning and rollbacks?',
      'How does GitHub import and CI/CD work?',
      'Which storage providers work with ShipDrop?',
    ]);
  });
});

describe('SEO, AEO and brand asset routes', () => {
  test('GET / serves complete metadata using the request origin even with auth required', async () => {
    const app = createApp();
    const res = await app.request('https://shipdrop-delta.vercel.app/', {}, makeEnv());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(
      'ShipDrop is a self-hosted, zero-server-state static site publisher for Cloudflare R2, AWS S3, and MinIO with instant versioning, PR previews, SPA routing, and GitHub Actions CI/CD.'
    );
    expect(html).toContain('<link rel="canonical" href="https://shipdrop-delta.vercel.app/" />');
    expect(html).toContain('property="og:image" content="https://shipdrop-delta.vercel.app/og-image.png"');
    expect(html).toContain('property="og:image:width" content="1200"');
    expect(html).toContain('property="og:image:height" content="630"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('href="/favicon.svg"');
    expect(html).toContain('href="/favicon.ico"');
    expect(html).toContain('href="/apple-touch-icon.png"');

    const match = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    expect(match).not.toBeNull();
    const jsonLd = JSON.parse(match![1]) as { '@graph': Array<Record<string, unknown>> };
    const types = jsonLd['@graph'].map((item) => item['@type']);
    expect(types).toContain('WebApplication');
    expect(types).toContain('FAQPage');
  });

  test('robots.txt and sitemap.xml are public and use the request origin', async () => {
    const app = createApp();
    const robots = await app.request('https://shipdrop.amallick.workers.dev/robots.txt', {}, makeEnv());
    expect(robots.status).toBe(200);
    expect(robots.headers.get('content-type')).toContain('text/plain');
    const robotsText = await robots.text();
    expect(robotsText).toContain('User-agent: *');
    expect(robotsText).toContain('Allow: /');
    for (const bot of ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']) {
      expect(robotsText).toContain(`User-agent: ${bot}`);
    }
    expect(robotsText).toContain('Sitemap: https://shipdrop.amallick.workers.dev/sitemap.xml');

    const sitemap = await app.request('https://shipdrop.amallick.workers.dev/sitemap.xml', {}, makeEnv());
    expect(sitemap.status).toBe(200);
    const sitemapText = await sitemap.text();
    expect(sitemapText).toContain('<urlset');
    expect(sitemapText).toContain('https://shipdrop.amallick.workers.dev/');
    expect(sitemapText).toContain('https://shipdrop.amallick.workers.dev/llms.txt');
  });

  test('llms.txt is public, plain text and describes ShipDrop accurately', async () => {
    const app = createApp();
    const res = await app.request('https://origin.test/llms.txt', {}, makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    expect(text).toContain('ShipDrop');
    expect(text).toContain('Cloudflare R2');
    expect(text).toContain('MinIO');
    expect(text).toContain('GitHub Actions');
    expect(text).toContain('/api/deploy');
    expect(text).toContain('version');
  });

  test('favicon, apple-touch-icon and og-image return the expected bytes and cache headers', async () => {
    const app = createApp();
    const faviconSvg = await app.request('http://localhost/favicon.svg', {}, makeEnv());
    expect(faviconSvg.status).toBe(200);
    expect(faviconSvg.headers.get('content-type')).toContain('image/svg+xml');
    expect(faviconSvg.headers.get('cache-control')).toContain('public');
    expect(faviconSvg.headers.get('cache-control')).toContain('max-age=86400');
    expect(await faviconSvg.text()).toContain('<svg');

    const faviconIco = await app.request('http://localhost/favicon.ico', {}, makeEnv());
    expect(faviconIco.status).toBe(200);
    expect(faviconIco.headers.get('cache-control')).toContain('max-age=86400');

    const apple = await app.request('http://localhost/apple-touch-icon.png', {}, makeEnv());
    expect(apple.status).toBe(200);
    expect(apple.headers.get('content-type')).toBe('image/png');
    const appleBytes = new Uint8Array(await apple.arrayBuffer());
    expect(Array.from(appleBytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const og = await app.request('http://localhost/og-image.png', {}, makeEnv());
    expect(og.status).toBe(200);
    expect(og.headers.get('content-type')).toBe('image/png');
    expect(og.headers.get('cache-control')).toContain('max-age=86400');
    const ogBytes = new Uint8Array(await og.arrayBuffer());
    expect(Array.from(ogBytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });
});
