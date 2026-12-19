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

/**
 * Rewrite root-relative Vite/React asset references in an HTML document so
 * they resolve under `/sites/<slug>/`. Absolute URLs, protocol-relative URLs,
 * relative URLs, hashes, data URLs and already-prefixed paths stay unchanged.
 */
export function rewriteHtmlForSitePrefix(html: string, slug: string): string {
  if (!html) return html;
  const prefix = `/sites/${slug}/`;
  return html.replace(
    /(\s(?:src|href|action|poster)\s*=\s*)(["'])(\/[^"']*)\2/gi,
    (match, attr: string, quote: string, value: string) => {
      if (!value.startsWith('/') || value.startsWith('//')) return match;
      if (value === `/sites/${slug}` || value.startsWith(prefix)) return match;
      return `${attr}${quote}${prefix}${value.slice(1)}${quote}`;
    }
  );
}

/**
 * Public router for `/sites/:slug` and `/sites/:slug/*`. This handler is
 * intentionally not gated by authentication.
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

  // Exact `/sites/:slug` (no trailing slash).
  if (rawRest === '') {
    if (redirectMode) {
      return redirectResponse(
        `${base}/sites/${slug}/index.html${queryWithoutRedirect(url)}`
      );
    }
    return redirectResponse(`/sites/${slug}/${url.search}`);
  }

  const trimmedRest = decodedRest.replace(/^\/+/, '');
  const isDirectory = trimmedRest === '' || trimmedRest.endsWith('/');
  const targetSubpath = isDirectory ? `${trimmedRest}index.html` : trimmedRest;
  const requestedSegment = isDirectory
    ? ''
    : trimmedRest.split('/').pop() || '';
  const hasStaticExtension = requestedSegment.includes('.');

  if (redirectMode) {
    return redirectResponse(
      `${base}/sites/${slug}/${encodePath(targetSubpath)}${queryWithoutRedirect(url)}`
    );
  }

  const upstreamMethod = method === 'HEAD' ? 'HEAD' : 'GET';

  const proxyHtml = async (upstream: Response): Promise<Response> => {
    const text = upstreamMethod === 'HEAD' ? '' : await upstream.text();
    const body = upstreamMethod === 'HEAD' ? null : rewriteHtmlForSitePrefix(text, slug);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': HTML_CACHE_CONTROL,
      },
    });
  };

  const targetUrl = `${base}/sites/${slug}/${encodePath(targetSubpath)}`;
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
    const indexUrl = `${base}/sites/${slug}/index.html`;
    const indexResponse = await fetchImpl(indexUrl, { method: upstreamMethod });
    if (indexResponse.status === 200) {
      return proxyHtml(indexResponse);
    }
    return textResponse('Not Found', 404);
  }

  return textResponse('Upstream error', 502);
}
