import type { RuntimeEnv } from './env.js';
import { sanitizeSlug } from './normalize.js';

const HTML_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
const ASSET_CACHE_CONTROL = 'public, max-age=3600';

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function textResponse(message: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      ...headers,
    },
  });
}

function redirectResponse(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location },
  });
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function encodePath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function queryWithoutRedirect(url: URL): string {
  const params = new URLSearchParams(url.searchParams);
  params.delete('redirect');
  const query = params.toString();
  return query ? `?${query}` : '';
}

function isSafeScopedId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(value) && !value.includes('..');
}

/**
 * Rewrite root-relative Vite/React asset references in an HTML document so
 * they resolve under the given path prefix (for example `/sites/my-site/`).
 * Absolute URLs, protocol-relative URLs, relative URLs, hashes, data URLs and
 * already-prefixed paths stay unchanged.
 */
export function rewriteHtmlForPrefix(html: string, prefix: string): string {
  if (!html) return html;
  const normalizedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`;
  const barePrefix = normalizedPrefix.slice(0, -1);
  return html.replace(
    /(\s(?:src|href|action|poster)\s*=\s*)(["'])(\/[^"']*)\2/gi,
    (match, attr: string, quote: string, value: string) => {
      if (!value.startsWith('/') || value.startsWith('//')) return match;
      if (value === barePrefix || value.startsWith(normalizedPrefix)) return match;
      return `${attr}${quote}${normalizedPrefix}${value.slice(1)}${quote}`;
    }
  );
}

export function rewriteHtmlForSitePrefix(html: string, slug: string): string {
  return rewriteHtmlForPrefix(html, `/sites/${slug}/`);
}

/**
 * Inject the site's runtime environment variables into an HTML document as
 * `window.__SHIPDROP_ENV__`. Replaces any previous injection and inserts the
 * script right after the opening `<head>` tag so it runs before app scripts.
 */
export function injectRuntimeEnv(
  html: string,
  envVars: Record<string, string>
): string {
  if (!envVars || Object.keys(envVars).length === 0) return html;
  const safeJson = JSON.stringify(envVars)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const snippet = `<script data-shipdrop-env="1">window.__SHIPDROP_ENV__=Object.freeze(${safeJson});</script>`;
  const stripped = html.replace(
    /<script\b[^>]*\bdata-shipdrop-env\s*=\s*["']?1["']?[^>]*>[\s\S]*?<\/script>/gi,
    ''
  );
  const headOpen = /<head\b[^>]*>/i.exec(stripped);
  if (headOpen && headOpen.index !== undefined) {
    const insertAt = headOpen.index + headOpen[0].length;
    return stripped.slice(0, insertAt) + snippet + stripped.slice(insertAt);
  }
  return snippet + stripped;
}

interface ResolvedTarget {
  storePrefix: string;
  urlPrefix: string;
}

/**
 * Public router for `/sites/:slug`, `/sites/:slug/*`,
 * `/sites/:slug/versions/:versionId/*` and `/sites/:slug/previews/:previewId/*`.
 * This handler is intentionally not gated by authentication.
 */
export async function handleSiteProxy(
  request: Request,
  env: RuntimeEnv,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return textResponse('Method Not Allowed', 405, { allow: 'GET, HEAD' });
  }

  const url = new URL(request.url);
  const match = /^\/sites\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (!match) {
    return textResponse('Not Found', 404);
  }

  const rawSlug = match[1];
  const decodedSlug = safeDecode(rawSlug);
  if (
    decodedSlug === null ||
    decodedSlug.includes('\0') ||
    decodedSlug.includes('..')
  ) {
    return textResponse('Invalid site slug', 400);
  }
  const slug = sanitizeSlug(decodedSlug);
  if (!slug || slug !== decodedSlug) {
    return textResponse('Invalid site slug', 400);
  }

  const rawRest = match[2] ?? '';
  const decodedRest = safeDecode(rawRest);
  if (decodedRest === null || decodedRest.includes('\0')) {
    return textResponse('Invalid site path', 400);
  }
  if (decodedRest.split('/').some((segment) => segment === '..')) {
    return textResponse('Invalid site path', 400);
  }

  // Never expose the site manifest or an env manifest through the public proxy.
  if (/_shipdrop(?:\.env)?\.json/i.test(url.pathname) || /_shipdrop(?:\.env)?\.json/i.test(decodedRest)) {
    return textResponse('Not Found', 404);
  }

  const baseRaw = env.SHIPDROP_PUBLIC_BASE_URL?.trim();
  if (!baseRaw) {
    return textResponse(
      'SHIPDROP_PUBLIC_BASE_URL is not configured. Set SHIPDROP_PUBLIC_BASE_URL to enable /sites/:slug routing.',
      503
    );
  }
  const base = baseRaw.replace(/\/+$/, '');

  const redirectMode =
    url.searchParams.get('redirect') === '1' ||
    env.SHIPDROP_SITE_ROUTING_MODE === 'redirect';

  // Detect scoped version/preview routing.
  const restClean = decodedRest.replace(/^\/+/, '');
  const segments = restClean.split('/');
  let target: ResolvedTarget = {
    storePrefix: `sites/${slug}`,
    urlPrefix: `/sites/${slug}`,
  };
  let scopedBase: string | null = null;

  if (segments[0] === 'versions' || segments[0] === 'previews') {
    const kind = segments[0];
    const scopedId = segments[1] ?? '';
    if (!isSafeScopedId(scopedId)) {
      return textResponse('Invalid ' + kind.slice(0, -1) + ' id', 400);
    }
    target = {
      storePrefix: `sites/${slug}/${kind}/${scopedId}`,
      urlPrefix: `/sites/${slug}/${kind}/${scopedId}`,
    };
    scopedBase = `${target.urlPrefix}/`;
    // Exact `/sites/:slug/versions/:id` (or previews) → 302 to trailing slash.
    const exactScoped = restClean === `${kind}/${scopedId}` && !rawRest.endsWith('/');
    if (exactScoped) {
      return redirectResponse(`${target.urlPrefix}/${url.search}`);
    }
  }

  // Exact `/sites/:slug` (no trailing slash).
  if (rawRest === '' && scopedBase === null) {
    if (redirectMode) {
      return redirectResponse(
        `${base}/sites/${slug}/index.html${queryWithoutRedirect(url)}`
      );
    }
    return redirectResponse(`/sites/${slug}/${url.search}`);
  }

  let trimmedRest: string;
  if (scopedBase !== null) {
    const prefixParts = target.urlPrefix.split('/').filter(Boolean);
    const parts = restClean.split('/').filter((p) => p !== '');
    // Drop the scoped prefix segments (sites, slug, kind, id) — restClean
    // already starts at `versions/` or `previews/`.
    void prefixParts;
    trimmedRest = parts.slice(2).join('/');
    if (restClean.endsWith('/')) trimmedRest += '/';
  } else {
    trimmedRest = restClean;
  }

  const isDirectory = trimmedRest === '' || trimmedRest.endsWith('/');
  const cleanTrimmed = trimmedRest.replace(/^\/+/, '');
  const targetSubpath = isDirectory ? `${cleanTrimmed}index.html` : cleanTrimmed;
  const requestedSegment = isDirectory
    ? ''
    : cleanTrimmed.split('/').pop() || '';
  const hasStaticExtension = requestedSegment.includes('.');

  if (redirectMode) {
    return redirectResponse(
      `${base}/${target.storePrefix}/${encodePath(targetSubpath)}${queryWithoutRedirect(url)}`
    );
  }

  const upstreamMethod = method === 'HEAD' ? 'HEAD' : 'GET';
  const htmlPrefix = `${target.urlPrefix}/`;

  const loadSiteEnvVars = async (): Promise<Record<string, string>> => {
    try {
      const manifestRes = await fetchImpl(`${base}/sites/${slug}/_shipdrop.json`);
      if (manifestRes.status === 200) {
        const manifest = (await manifestRes.json()) as { envVars?: unknown };
        if (
          manifest &&
          manifest.envVars &&
          typeof manifest.envVars === 'object' &&
          !Array.isArray(manifest.envVars)
        ) {
          return manifest.envVars as Record<string, string>;
        }
      }
    } catch {
      // Missing or invalid manifests fall back to empty env.
    }
    return {};
  };

  // Start loading the manifest early for HTML requests so it stays a best-effort
  // lookup and HTML still renders even when the manifest is missing.
  const mightBeHtml = !hasStaticExtension || /\.html?$/i.test(targetSubpath);
  const prefetchedEnv: Promise<Record<string, string>> | null =
    upstreamMethod !== 'HEAD' && mightBeHtml ? loadSiteEnvVars() : null;

  const proxyHtml = async (upstream: Response): Promise<Response> => {
    const text = upstreamMethod === 'HEAD' ? '' : await upstream.text();
    if (upstreamMethod === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': HTML_CACHE_CONTROL,
        },
      });
    }
    const siteEnvVars = await (prefetchedEnv ?? loadSiteEnvVars());
    const body = injectRuntimeEnv(rewriteHtmlForPrefix(text, htmlPrefix), siteEnvVars);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': HTML_CACHE_CONTROL,
      },
    });
  };

  const targetUrl = `${base}/${target.storePrefix}/${encodePath(targetSubpath)}`;
  const upstream = await fetchImpl(targetUrl, { method: upstreamMethod });

  if (upstream.status === 200) {
    const contentType = upstream.headers.get('content-type') || '';
    const isHtml =
      /text\/html/i.test(contentType) || /\.html?$/i.test(targetSubpath);
    if (isHtml) {
      return proxyHtml(upstream);
    }
    const body = upstreamMethod === 'HEAD' ? null : await upstream.arrayBuffer();
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': contentType || 'application/octet-stream',
        'cache-control':
          upstream.headers.get('cache-control') || ASSET_CACHE_CONTROL,
      },
    });
  }

  if (upstream.status === 404) {
    if (hasStaticExtension) {
      return textResponse('Not Found', 404);
    }
    const indexUrl = `${base}/${target.storePrefix}/index.html`;
    const indexResponse = await fetchImpl(indexUrl, { method: upstreamMethod });
    if (indexResponse.status === 200) {
      return proxyHtml(indexResponse);
    }
    return textResponse('Not Found', 404);
  }

  return textResponse('Upstream error', 502);
}
