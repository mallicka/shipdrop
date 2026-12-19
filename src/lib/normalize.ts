import { unzipSync } from 'fflate';
import type { InputFile, NormalizedFile } from './types.js';

export class NormalizeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NormalizeError';
  }
}

const ADJECTIVES = [
  'swift',
  'bright',
  'calm',
  'lucky',
  'bold',
  'fresh',
  'quiet',
  'sharp',
  'warm',
  'clean',
  'rapid',
  'steady',
  'vivid',
  'brave',
  'sunny',
  'clear',
];

const NOUNS = [
  'maple',
  'river',
  'comet',
  'harbor',
  'falcon',
  'cedar',
  'pixel',
  'meadow',
  'ember',
  'orbit',
  'sparrow',
  'willow',
  'canyon',
  'beacon',
  'lagoon',
  'summit',
];

/**
 * Sanitize a user-provided slug to `[a-z0-9-]`.
 */
export function sanitizeSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
}

/**
 * Generate a readable slug such as `swift-maple-4219`.
 */
export function generateSlug(): string {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  const digits = Math.floor(1000 + Math.random() * 9000);
  return `${adj}-${noun}-${digits}`;
}

/**
 * Validate and normalize a relative upload path.
 * Rejects absolute paths, `..` traversal segments, and null bytes.
 */
export function normalizePath(input: string): string {
  if (typeof input !== 'string') {
    throw new NormalizeError('Path must be a string');
  }
  if (input.includes('\0')) {
    throw new NormalizeError('Invalid path: contains null byte');
  }
  const raw = input.replace(/\\/g, '/');
  if (raw.startsWith('/')) {
    throw new NormalizeError(`Invalid path: absolute path not allowed (${input})`);
  }
  const segments: string[] = [];
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      throw new NormalizeError(`Invalid path: traversal not allowed (${input})`);
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw new NormalizeError('Invalid path: empty path');
  }
  return segments.join('/');
}

function isJunkPath(path: string): boolean {
  const segments = path.split('/');
  if (segments.includes('__MACOSX')) return true;
  const base = segments[segments.length - 1];
  if (base === '.DS_Store') return true;
  return false;
}

function hasCommonRoot(files: NormalizedFile[]): boolean {
  if (files.length === 0) return false;
  const firstSegments = files.map((file) => file.path.split('/'));
  if (!firstSegments.every((segments) => segments.length > 1)) return false;
  const root = firstSegments[0][0];
  return firstSegments.every((segments) => segments[0] === root);
}

function stripCommonRoot(files: NormalizedFile[]): NormalizedFile[] {
  let current = files;
  while (hasCommonRoot(current)) {
    current = current.map((file) => ({
      ...file,
      path: file.path.split('/').slice(1).join('/'),
    }));
  }
  return current;
}

function renameSingleRootHtml(files: NormalizedFile[]): NormalizedFile[] {
  const hasIndex = files.some(
    (file) => file.path.toLowerCase() === 'index.html'
  );
  if (hasIndex) return files;
  const rootHtml = files.filter(
    (file) => !file.path.includes('/') && /\.html?$/i.test(file.path)
  );
  if (rootHtml.length !== 1) return files;
  const target = rootHtml[0];
  return files.map((file) =>
    file === target ? { ...file, path: 'index.html' } : file
  );
}

function validateUnique(paths: NormalizedFile[]): void {
  const seen = new Set<string>();
  for (const file of paths) {
    if (seen.has(file.path)) {
      throw new NormalizeError(`Duplicate file path: ${file.path}`);
    }
    seen.add(file.path);
  }
}

function extractZip(data: Uint8Array): NormalizedFile[] {
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new NormalizeError(`Invalid zip archive: ${message}`);
  }
  const files: NormalizedFile[] = [];
  for (const [rawName, entryData] of Object.entries(unzipped)) {
    if (rawName.endsWith('/')) continue;
    const slashName = rawName.replace(/\\/g, '/');
    if (isJunkPath(slashName)) continue;
    const path = normalizePath(rawName);
    if (isJunkPath(path)) continue;
    files.push({ path, data: entryData });
  }
  if (files.length === 0) {
    throw new NormalizeError('Zip archive contains no usable files');
  }
  return files;
}

/**
 * Normalize uploaded files according to ShipDrop rules:
 * - Single `.zip` archive is extracted server-side (ignoring `__MACOSX/` and `.DS_Store`).
 * - Common single root folder prefix is stripped.
 * - A single root `.html` file is renamed to `index.html`.
 * - A single uploaded `.html` file (anywhere) is renamed to `index.html`.
 * - All paths are validated against traversal.
 */
export function normalizeFiles(inputs: InputFile[]): NormalizedFile[] {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new NormalizeError('No files provided');
  }

  const validated: NormalizedFile[] = inputs.map((input) => {
    if (!(input.data instanceof Uint8Array)) {
      throw new NormalizeError(`Invalid file data for ${input.path}`);
    }
    return {
      path: normalizePath(input.path),
      data: input.data,
    };
  });

  let files: NormalizedFile[];

  if (validated.length === 1 && /\.zip$/i.test(validated[0].path)) {
    files = extractZip(validated[0].data);
    files = stripCommonRoot(files);
    files = renameSingleRootHtml(files);
  } else if (validated.length === 1 && /\.html?$/i.test(validated[0].path)) {
    files = [{ path: 'index.html', data: validated[0].data }];
  } else {
    files = stripCommonRoot(validated);
    files = renameSingleRootHtml(files);
  }

  validateUnique(files);

  if (files.length === 0) {
    throw new NormalizeError('No files provided');
  }

  return files;
}

/**
 * Convert an HTML path check helper used by the deploy step.
 */
export function isHtmlPath(path: string): boolean {
  return /\.html?$/i.test(path);
}
