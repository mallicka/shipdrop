const MIME_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  wasm: 'application/wasm',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  pdf: 'application/pdf',
  zip: 'application/zip',
  gz: 'application/gzip',
  br: 'application/x-br',
  yaml: 'text/yaml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  toml: 'text/plain; charset=utf-8',
};

export function getContentType(path: string): string {
  const clean = path.split('?')[0].split('#')[0];
  const parts = clean.split('/');
  const base = (parts[parts.length - 1] || '').toLowerCase();
  if (base === 'env.js') return 'text/javascript; charset=utf-8';
  const dot = base.lastIndexOf('.');
  if (dot === -1) return 'application/octet-stream';
  const ext = base.slice(dot + 1);
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

export function getCacheControl(path: string): string {
  const clean = path.split('?')[0].split('#')[0];
  const lower = clean.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (
    base === 'env.js' ||
    lower.endsWith('.html') ||
    lower.endsWith('.htm') ||
    lower.endsWith('.json')
  ) {
    return 'no-cache';
  }
  return 'public, max-age=31536000, immutable';
}
