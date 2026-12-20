import {
  S3Client,
  HeadBucketCommand,
  PutObjectCommand,
  ListObjectsV2Command,
  GetObjectCommand,
  DeleteObjectsCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import type {
  ActivateVersionResult,
  DeletePreviewResult,
  DeleteResult,
  DeleteVersionResult,
  DeployResult,
  GitHubSiteLink,
  ListVersionsResult,
  NormalizedFile,
  RenameResult,
  SiteEnvResult,
  SiteMetadata,
  SitePreview,
  SiteVersion,
  StorageConfig,
  TestConnectionResult,
} from './types.js';
import { getCacheControl, getContentType } from './mime.js';
import { injectEnvIntoHtml, generateEnvJs } from './env-inject.js';
import { isHtmlPath } from './normalize.js';

export class StorageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageConfigError';
  }
}

export class SiteNotFoundError extends Error {
  readonly status = 404;
  constructor(slug: string) {
    super(`Site "${slug}" not found`);
    this.name = 'SiteNotFoundError';
  }
}

export class SiteConflictError extends Error {
  readonly status = 409;
  readonly slug: string;
  readonly suggestedSlug?: string;
  constructor(slug: string, suggestedSlug?: string) {
    super(`A site with slug "${slug}" already exists`);
    this.name = 'SiteConflictError';
    this.slug = slug;
    this.suggestedSlug = suggestedSlug;
  }
}

export function generateUniqueSlugSuffix(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 7);
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_ENV_VARS = 100;
const MAX_ENV_JSON_BYTES = 64 * 1024;

/**
 * Validate and normalize per-site environment variables.
 * Rejects invalid keys, enforces limits, strips carriage returns and sorts keys.
 */
export function validateAndNormalizeEnvVars(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('envVars must be a JSON object');
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_ENV_VARS) {
    throw new Error(`Too many environment variables. Maximum is ${MAX_ENV_VARS}.`);
  }
  const normalized: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!ENV_KEY_PATTERN.test(key)) {
      throw new Error(
        `Invalid environment variable key "${rawKey}". Use letters, numbers, and underscores, starting with a letter or underscore.`
      );
    }
    let value: string;
    if (rawValue === null || rawValue === undefined) value = '';
    else if (typeof rawValue === 'string') value = rawValue;
    else if (typeof rawValue === 'number' || typeof rawValue === 'boolean') value = String(rawValue);
    else {
      throw new Error(`Environment variable "${key}" must be a string`);
    }
    normalized[key] = value.replace(/\r/g, '');
  }
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(normalized).sort()) sorted[key] = normalized[key];
  if (new TextEncoder().encode(JSON.stringify(sorted)).byteLength > MAX_ENV_JSON_BYTES) {
    throw new Error('Environment variables are too large. Maximum total size is 64 KB.');
  }
  return sorted;
}

export async function getSiteEnvVars(
  config: StorageConfig,
  slug: string
): Promise<SiteEnvResult> {
  const client = createS3Client(config);
  try {
    const existing = await readSiteManifest(client, config.bucket, slug);
    let envVars: Record<string, string> = {};
    if (
      existing?.envVars &&
      typeof existing.envVars === 'object' &&
      !Array.isArray(existing.envVars)
    ) {
      try {
        envVars = validateAndNormalizeEnvVars(existing.envVars);
      } catch {
        envVars = {};
      }
    }
    const envKeys = Object.keys(envVars).sort();
    return {
      ok: true,
      slug,
      envVars,
      envKeys,
      count: envKeys.length,
      updatedAt:
        typeof existing?.updatedAt === 'string' ? existing.updatedAt : undefined,
    };
  } finally {
    client.destroy();
  }
}

export async function setSiteEnvVars(
  config: StorageConfig,
  slug: string,
  rawEnvVars: unknown
): Promise<SiteEnvResult> {
  const envVars = validateAndNormalizeEnvVars(rawEnvVars);
  const envKeys = Object.keys(envVars).sort();
  const now = new Date().toISOString();
  const client = createS3Client(config);
  const bucket = config.bucket;
  try {
    const existing = await readSiteManifest(client, bucket, slug);
    const manifest: SiteMetadata = {
      slug,
      createdAt:
        typeof existing?.createdAt === 'string' && existing.createdAt
          ? existing.createdAt
          : now,
      updatedAt: now,
      fileCount: typeof existing?.fileCount === 'number' ? existing.fileCount : 0,
      envKeys,
      envVars,
      totalBytes: typeof existing?.totalBytes === 'number' ? existing.totalBytes : 0,
      publicUrl:
        typeof existing?.publicUrl === 'string' && existing.publicUrl
          ? existing.publicUrl
          : computePublicUrl(config, slug),
    };
    if (typeof existing?.spa === 'boolean') manifest.spa = existing.spa;
    if (typeof existing?.activeVersion === 'string') manifest.activeVersion = existing.activeVersion;
    if (typeof existing?.versionCount === 'number') manifest.versionCount = existing.versionCount;
    if (Array.isArray(existing?.versions)) manifest.versions = existing.versions;
    const github = normalizeGithubLink(existing?.github);
    if (github) manifest.github = github;
    await writeManifest(client, bucket, slug, manifest);
    return {
      ok: true,
      slug,
      envVars,
      envKeys,
      count: envKeys.length,
      updatedAt: now,
    };
  } finally {
    client.destroy();
  }
}

export class VersionNotFoundError extends Error {
  readonly status = 404;
  constructor(slug: string, versionId: string) {
    super(`Version "${versionId}" not found for site "${slug}"`);
    this.name = 'VersionNotFoundError';
  }
}

export class VersionActiveError extends Error {
  readonly status = 400;
  constructor() {
    super(
      'Cannot delete the currently active version. Activate another version first or delete the entire site.'
    );
    this.name = 'VersionActiveError';
  }
}

export class PreviewNotFoundError extends Error {
  readonly status = 404;
  constructor(slug: string, previewId: string) {
    super(`Preview "${previewId}" not found for site "${slug}"`);
    this.name = 'PreviewNotFoundError';
  }
}

export function computeVersionPublicUrl(
  config: StorageConfig,
  slug: string,
  versionId: string
): string {
  return computeScopedPublicUrl(config, slug, `versions/${versionId}`);
}

export function computePreviewPublicUrl(
  config: StorageConfig,
  slug: string,
  previewId: string
): string {
  return computeScopedPublicUrl(config, slug, `previews/${previewId}`);
}

function computeScopedPublicUrl(
  config: StorageConfig,
  slug: string,
  scoped: string
): string {
  const c = normalizeStorageConfig(config);
  const publicBaseUrl = (c.publicBaseUrl ?? '').trim();
  if (publicBaseUrl) {
    return `${publicBaseUrl.replace(/\/+$/, '')}/sites/${slug}/${scoped}/index.html`;
  }
  const endpoint = (c.endpoint ?? '').trim();
  if (endpoint && c.forcePathStyle !== false) {
    return `${endpoint.replace(/\/+$/, '')}/${c.bucket}/sites/${slug}/${scoped}/index.html`;
  }
  return `https://${c.bucket}.s3.${c.region}.amazonaws.com/sites/${slug}/${scoped}/index.html`;
}

/**
 * Validate a storage config object from an untrusted JSON body.
 */
export function validateStorageConfig(config: unknown): string | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return 'config must be a JSON object';
  }
  const c = config as Record<string, unknown>;
  for (const field of ['region', 'bucket', 'accessKeyId', 'secretAccessKey'] as const) {
    if (typeof c[field] !== 'string' || c[field].trim() === '') {
      return `Missing required config field: ${field}`;
    }
  }
  if (c.endpoint !== undefined && typeof c.endpoint !== 'string') {
    return 'config.endpoint must be a string';
  }
  if (c.publicBaseUrl !== undefined && typeof c.publicBaseUrl !== 'string') {
    return 'config.publicBaseUrl must be a string';
  }
  if (c.forcePathStyle !== undefined && typeof c.forcePathStyle !== 'boolean') {
    return 'config.forcePathStyle must be a boolean';
  }
  return null;
}

/**
 * Remove a trailing `/<bucket>` (with optional trailing slash) from a URL.
 * Cloudflare's R2 dashboard copies the S3 endpoint with the bucket name appended,
 * which would otherwise make the SDK address `/<bucket>/<bucket>/...`.
 */
export function stripTrailingBucketSegment(url: string, bucket: string): string {
  const trimmed = url.trim();
  const b = bucket.trim();
  if (!trimmed || !b) return trimmed;
  const withoutSlashes = trimmed.replace(/\/+$/, '');
  const suffix = `/${b}`;
  if (withoutSlashes.endsWith(suffix)) {
    const stripped = withoutSlashes.slice(0, -suffix.length);
    // Only strip when a bare origin like "https://host" remains.
    if (/^https?:\/\/[^/]+$/i.test(stripped)) return stripped;
  }
  return trimmed;
}

function isR2DevUrl(url: string): boolean {
  try {
    return /\.r2\.dev$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Normalize a storage config: strip a trailing `/<bucket>` from the endpoint,
 * and from an r2.dev public base URL (other public base URLs such as MinIO
 * path-style `http://host:9000/<bucket>` legitimately include the bucket).
 */
export function normalizeStorageConfig(config: StorageConfig): StorageConfig {
  const bucket = String(config.bucket ?? '');
  const next: StorageConfig = { ...config };
  if (typeof config.endpoint === 'string' && config.endpoint.trim()) {
    next.endpoint = stripTrailingBucketSegment(config.endpoint, bucket);
  }
  if (typeof config.publicBaseUrl === 'string' && config.publicBaseUrl.trim()) {
    const pub = config.publicBaseUrl.trim();
    next.publicBaseUrl = isR2DevUrl(pub) ? stripTrailingBucketSegment(pub, bucket) : pub;
  }
  return next;
}

/**
 * Ensure a site URL points at the site's index.html. Raw object stores
 * (Cloudflare R2 r2.dev, MinIO, plain S3 endpoints) do not resolve a trailing
 * slash to index.html.
 */
export function ensureIndexHtmlUrl(url: string): string {
  const u = url.trim();
  if (!u) return u;
  if (/\/index\.html(?:[?#].*)?$/i.test(u)) return u;
  return `${u.replace(/\/+$/, '')}/index.html`;
}

export function computePublicUrl(config: StorageConfig, slug: string): string {
  const c = normalizeStorageConfig(config);
  const publicBaseUrl = (c.publicBaseUrl ?? '').trim();
  if (publicBaseUrl) {
    return `${publicBaseUrl.replace(/\/+$/, '')}/sites/${slug}/index.html`;
  }
  const endpoint = (c.endpoint ?? '').trim();
  if (endpoint && c.forcePathStyle !== false) {
    return `${endpoint.replace(/\/+$/, '')}/${c.bucket}/sites/${slug}/index.html`;
  }
  return `https://${c.bucket}.s3.${c.region}.amazonaws.com/sites/${slug}/index.html`;
}

/**
 * Create a stateless S3 client for a single request.
 */
export function createS3Client(config: StorageConfig): S3Client {
  const endpoint = (normalizeStorageConfig(config).endpoint ?? '').trim();
  return new S3Client({
    region: config.region || 'us-east-1',
    endpoint: endpoint || undefined,
    forcePathStyle: config.forcePathStyle ?? Boolean(endpoint),
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

export function formatStorageError(error: unknown): string {
  if (error instanceof Error) {
    const anyErr = error as Error & {
      name?: string;
      Code?: string;
      $metadata?: { httpStatusCode?: number };
    };
    const code = anyErr.Code || anyErr.name;
    const status = anyErr.$metadata?.httpStatusCode;
    const base = code && code !== 'Error' ? `${code}: ${error.message}` : error.message;
    return status ? `${base} (HTTP ${status})` : base;
  }
  return String(error);
}

async function readBodyAsString(body: unknown): Promise<string> {
  if (!body) return '';
  const streamBody = body as {
    transformToString?: () => Promise<string>;
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
  };
  if (typeof streamBody.transformToString === 'function') {
    return await streamBody.transformToString();
  }
  if (typeof streamBody[Symbol.asyncIterator] === 'function') {
    const chunks: Uint8Array[] = [];
    const decoder = new TextDecoder();
    let text = '';
    for await (const chunk of streamBody as AsyncIterable<unknown>) {
      const bytes =
        typeof chunk === 'string'
          ? new TextEncoder().encode(chunk)
          : (chunk as Uint8Array);
      chunks.push(bytes);
      text += decoder.decode(bytes, { stream: true });
    }
    text += decoder.decode();
    return text;
  }
  if (typeof body === 'object' && body !== null && 'transformToByteArray' in body) {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    return new TextDecoder().decode(bytes);
  }
  return String(body);
}

async function readBodyAsBytes(body: unknown): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const streamBody = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
    arrayBuffer?: () => Promise<ArrayBuffer>;
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
  };
  if (typeof streamBody.transformToByteArray === 'function') {
    return await streamBody.transformToByteArray();
  }
  if (typeof streamBody[Symbol.asyncIterator] === 'function') {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body as AsyncIterable<unknown>) {
      if (typeof chunk === 'string') {
        chunks.push(new TextEncoder().encode(chunk));
      } else if (chunk instanceof Uint8Array) {
        chunks.push(chunk);
      } else if (ArrayBuffer.isView(chunk)) {
        const view = chunk as ArrayBufferView;
        chunks.push(
          new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice()
        );
      } else if (chunk instanceof ArrayBuffer) {
        chunks.push(new Uint8Array(chunk));
      }
    }
    let total = 0;
    for (const chunk of chunks) total += chunk.byteLength;
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }
  if (typeof streamBody.arrayBuffer === 'function') {
    return new Uint8Array(await streamBody.arrayBuffer());
  }
  if (typeof body === 'string') return new TextEncoder().encode(body);
  return new Uint8Array();
}

export async function testConnection(config: StorageConfig): Promise<TestConnectionResult> {
  const client = createS3Client(config);
  try {
    try {
      await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404 || status === 403) {
        throw error;
      }
      throw error;
    }
    return {
      ok: true,
      bucket: config.bucket,
      endpoint:
        (config.endpoint ?? '').trim() || `https://s3.${config.region}.amazonaws.com`,
    };
  } finally {
    client.destroy();
  }
}

export interface DeployInput {
  slug: string;
  files: NormalizedFile[];
  env: Record<string, string>;
  note?: string;
  source?: 'upload' | 'github';
  commitSha?: string;
  mode?: 'create' | 'update';
  autoResolveSlug?: boolean;
  github?: GitHubSiteLink;
}

export interface CheckSlugAvailabilityResult {
  ok: true;
  slug: string;
  available: boolean;
  suggestedSlug: string;
}

export interface RegisterGitHubSiteInput {
  slug: string;
  github: GitHubSiteLink;
  autoResolveSlug?: boolean;
}

export interface RegisterGitHubSiteResult {
  ok: true;
  slug: string;
  publicUrl: string;
  createdAt: string;
  github: GitHubSiteLink;
}

type S3ClientType = ReturnType<typeof createS3Client>;

async function listAllKeys(
  client: S3ClientType,
  bucket: string,
  prefix: string
): Promise<string[]> {
  const keys: string[] = [];
  let continuationToken: string | undefined;
  do {
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );
    for (const obj of response.Contents ?? []) {
      if (obj.Key) keys.push(obj.Key);
    }
    continuationToken = response.IsTruncated
      ? response.NextContinuationToken
      : undefined;
  } while (continuationToken);
  return keys;
}

async function slugPrefixExists(
  client: S3ClientType,
  bucket: string,
  slug: string
): Promise<boolean> {
  const response = await client.send(
    new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: `sites/${slug}/`,
      MaxKeys: 1,
    })
  );
  return (response.Contents ?? []).length > 0;
}

async function generateUniqueSlug(
  client: S3ClientType,
  bucket: string,
  slug: string
): Promise<string> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const candidate = `${slug}-${generateUniqueSlugSuffix()}`;
    if (!(await slugPrefixExists(client, bucket, candidate))) return candidate;
  }
  throw new SiteConflictError(slug);
}

/**
 * O(1) existence check for a site slug using a single MaxKeys=1 list.
 */
export async function siteExists(
  config: StorageConfig,
  slug: string
): Promise<boolean> {
  const client = createS3Client(config);
  try {
    return await slugPrefixExists(client, config.bucket, slug);
  } finally {
    client.destroy();
  }
}

/**
 * Check whether a slug is free and return a verified-free suffixed suggestion
 * when it is already taken.
 */
export async function checkSlugAvailability(
  config: StorageConfig,
  rawSlug: string
): Promise<CheckSlugAvailabilityResult> {
  const slug = sanitizeSlugClient(rawSlug);
  const client = createS3Client(config);
  try {
    const exists = slug ? await slugPrefixExists(client, config.bucket, slug) : false;
    if (!exists) {
      return { ok: true, slug, available: true, suggestedSlug: slug };
    }
    const suggestedSlug = await generateUniqueSlug(client, config.bucket, slug);
    return { ok: true, slug, available: false, suggestedSlug };
  } finally {
    client.destroy();
  }
}

function normalizeGithubLink(raw: unknown): GitHubSiteLink | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const g = raw as Record<string, unknown>;
  if (
    typeof g.owner !== 'string' ||
    typeof g.repo !== 'string' ||
    typeof g.fullName !== 'string'
  ) {
    return undefined;
  }
  const link: GitHubSiteLink = {
    owner: g.owner,
    repo: g.repo,
    fullName: g.fullName,
    branch: typeof g.branch === 'string' && g.branch ? g.branch : 'main',
  };
  if (typeof g.workflowPath === 'string') link.workflowPath = g.workflowPath;
  if (typeof g.framework === 'string') link.framework = g.framework;
  if (typeof g.installCommand === 'string') link.installCommand = g.installCommand;
  if (typeof g.buildCommand === 'string') link.buildCommand = g.buildCommand;
  if (typeof g.outputDir === 'string') link.outputDir = g.outputDir;
  if (typeof g.enablePreviews === 'boolean') link.enablePreviews = g.enablePreviews;
  return link;
}

async function deleteAllKeys(
  client: S3ClientType,
  bucket: string,
  keys: string[]
): Promise<number> {
  if (keys.length === 0) return 0;
  let deletedCount = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    try {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: batch.map((Key) => ({ Key })),
            Quiet: false,
          },
        })
      );
      deletedCount += batch.length;
    } catch {
      for (const key of batch) {
        await client.send(
          new DeleteObjectCommand({ Bucket: bucket, Key: key })
        );
        deletedCount += 1;
      }
    }
  }
  return deletedCount;
}

async function getObjectBytes(
  client: S3ClientType,
  bucket: string,
  key: string
): Promise<{ body: Uint8Array; contentType: string; cacheControl?: string } | null> {
  try {
    const object = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key })
    );
    return {
      body: await readBodyAsBytes(object.Body),
      contentType: object.ContentType || 'application/octet-stream',
      cacheControl: object.CacheControl,
    };
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } })
      .$metadata?.httpStatusCode;
    const name = (error as { name?: string }).name;
    if (status === 404 || name === 'NoSuchKey' || name === 'NotFound') {
      return null;
    }
    throw error;
  }
}

async function readSiteManifest(
  client: S3ClientType,
  bucket: string,
  slug: string
): Promise<Partial<SiteMetadata> | null> {
  const object = await getObjectBytes(client, bucket, `sites/${slug}/_shipdrop.json`);
  if (!object) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(object.body));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Partial<SiteMetadata>;
    }
  } catch {
    // Invalid manifest is treated as missing.
  }
  return null;
}

function sortVersions(versions: SiteVersion[]): SiteVersion[] {
  return [...versions].sort((a, b) => b.number - a.number);
}

function normalizeVersionList(raw: unknown): SiteVersion[] {
  if (!Array.isArray(raw)) return [];
  const versions: SiteVersion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const v = item as Partial<SiteVersion>;
    if (typeof v.id !== 'string' || !v.id) continue;
    const number = typeof v.number === 'number' ? v.number : Number(v.id.replace(/^v/, '')) || 1;
    versions.push({
      id: v.id,
      number,
      createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date(0).toISOString(),
      fileCount: typeof v.fileCount === 'number' ? v.fileCount : 0,
      totalBytes: typeof v.totalBytes === 'number' ? v.totalBytes : 0,
      envKeys: Array.isArray(v.envKeys) ? v.envKeys.map(String) : [],
      source: v.source === 'github' ? 'github' : v.source === 'upload' ? 'upload' : undefined,
      note: typeof v.note === 'string' ? v.note : undefined,
      commitSha: typeof v.commitSha === 'string' ? v.commitSha : undefined,
      publicUrl: typeof v.publicUrl === 'string' ? v.publicUrl : '',
    });
  }
  return sortVersions(versions);
}

function buildFileMap(
  files: NormalizedFile[],
  env: Record<string, string>
): Map<string, Uint8Array> {
  const encoder = new TextEncoder();
  const fileMap = new Map<string, Uint8Array>();
  for (const file of files) {
    if (isHtmlPath(file.path)) {
      const html = new TextDecoder().decode(file.data);
      const injected = injectEnvIntoHtml(html, env);
      fileMap.set(file.path, encoder.encode(injected));
    } else {
      fileMap.set(file.path, file.data);
    }
  }
  // Always write env.js at the site root, overwriting any uploaded file of that name.
  fileMap.set('env.js', encoder.encode(generateEnvJs(env)));
  return fileMap;
}

async function putFileMap(
  client: S3ClientType,
  bucket: string,
  prefix: string,
  fileMap: Map<string, Uint8Array>
): Promise<void> {
  const uploads: Promise<unknown>[] = [];
  for (const [path, data] of fileMap) {
    uploads.push(
      client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: `${prefix}${path}`,
          Body: data,
          ContentType: getContentType(path),
          CacheControl: getCacheControl(path),
        })
      )
    );
  }
  await Promise.all(uploads);
}

async function writeManifest(
  client: S3ClientType,
  bucket: string,
  slug: string,
  manifest: SiteMetadata
): Promise<void> {
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: `sites/${slug}/_shipdrop.json`,
      Body: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
      ContentType: 'application/json; charset=utf-8',
      CacheControl: 'no-cache',
    })
  );
}

function isRootLiveObject(relative: string): boolean {
  if (relative === '_shipdrop.json') return false;
  if (relative.startsWith('versions/')) return false;
  if (relative.startsWith('previews/')) return false;
  return true;
}

export async function deploySite(
  config: StorageConfig,
  input: DeployInput
): Promise<DeployResult> {
  const client = createS3Client(config);
  const bucket = config.bucket;
  let slug = input.slug;
  const createdAt = new Date().toISOString();

  try {
    if (input.mode === 'create') {
      const exists = await slugPrefixExists(client, bucket, slug);
      if (exists) {
        if (input.autoResolveSlug) {
          slug = await generateUniqueSlug(client, bucket, slug);
        } else {
          const suggestedSlug = await generateUniqueSlug(client, bucket, slug);
          throw new SiteConflictError(slug, suggestedSlug);
        }
      }
    }

    const existing = await readSiteManifest(client, bucket, slug);
    const existingEnvVars: Record<string, string> =
      existing?.envVars &&
      typeof existing.envVars === 'object' &&
      !Array.isArray(existing.envVars)
        ? (existing.envVars as Record<string, string>)
        : {};
    const mergedEnv: Record<string, string> = {
      ...existingEnvVars,
      ...(input.env ?? {}),
    };
    const envKeys = Object.keys(mergedEnv).sort();
    const existingVersions = normalizeVersionList(existing?.versions);
    const nextNumber =
      existingVersions.reduce((max, v) => Math.max(max, v.number), 0) + 1;
    const versionId = `v${nextNumber}`;
    const publicUrl = computePublicUrl(config, slug);
    const fileMap = buildFileMap(input.files, mergedEnv);
    let totalBytes = 0;
    for (const data of fileMap.values()) totalBytes += data.byteLength;

    // Upload to the immutable version snapshot and to the live root.
    await Promise.all([
      putFileMap(client, bucket, `sites/${slug}/versions/${versionId}/`, fileMap),
      putFileMap(client, bucket, `sites/${slug}/`, fileMap),
    ]);

    // Remove stale live root files, keeping versions/, previews/ and manifest.
    const rootKeys = await listAllKeys(client, bucket, `sites/${slug}/`);
    const keep = new Set(
      Array.from(fileMap.keys())
        .map((path) => `sites/${slug}/${path}`)
        .concat([`sites/${slug}/_shipdrop.json`])
    );
    const stale = rootKeys.filter((key) => {
      const relative = key.slice(`sites/${slug}/`.length);
      return isRootLiveObject(relative) && !keep.has(key);
    });
    await deleteAllKeys(client, bucket, stale);

    const version: SiteVersion = {
      id: versionId,
      number: nextNumber,
      createdAt,
      fileCount: fileMap.size,
      totalBytes,
      envKeys,
      source: input.source ?? 'upload',
      note: input.note,
      commitSha: input.commitSha,
      publicUrl: computeVersionPublicUrl(config, slug, versionId),
    };
    const versions = sortVersions([version, ...existingVersions]);

    const github = input.github ?? normalizeGithubLink(existing?.github);
    const manifest: SiteMetadata = {
      slug,
      createdAt,
      updatedAt: createdAt,
      fileCount: fileMap.size,
      envKeys,
      envVars: mergedEnv,
      totalBytes,
      publicUrl,
      activeVersion: versionId,
      versionCount: versions.length,
      versions,
      ...(github ? { github } : {}),
    };

    await writeManifest(client, bucket, slug, manifest);

    return {
      ok: true,
      slug,
      publicUrl,
      fileCount: fileMap.size,
      totalBytes,
      envKeys,
      createdAt,
      versionId,
      activeVersion: versionId,
      versionCount: versions.length,
      versions,
      ...(github ? { github } : {}),
    };
  } finally {
    client.destroy();
  }
}

export async function listSites(config: StorageConfig): Promise<SiteMetadata[]> {
  const client = createS3Client(config);
  try {
    interface SiteInfo {
      count: number;
      bytes: number;
      latest: Date;
    }
    const siteInfo = new Map<string, SiteInfo>();
    const manifestKeys = new Set<string>();
    let continuationToken: string | undefined;

    do {
      const response = await client.send(
        new ListObjectsV2Command({
          Bucket: config.bucket,
          Prefix: 'sites/',
          ContinuationToken: continuationToken,
        })
      );
      for (const obj of response.Contents ?? []) {
        const key = obj.Key ?? '';
        if (!key.startsWith('sites/')) continue;
        const rest = key.slice('sites/'.length);
        const slash = rest.indexOf('/');
        if (slash <= 0) continue;
        const slug = rest.slice(0, slash);
        const relative = rest.slice(slash + 1);
        if (!relative) continue;
        if (relative === '_shipdrop.json') {
          manifestKeys.add(key);
        }
        const info = siteInfo.get(slug) ?? {
          count: 0,
          bytes: 0,
          latest: new Date(0),
        };
        info.count += 1;
        info.bytes += obj.Size ?? 0;
        const modified = obj.LastModified ? new Date(obj.LastModified) : new Date(0);
        if (modified.getTime() > info.latest.getTime()) info.latest = modified;
        siteInfo.set(slug, info);
      }
      continuationToken = response.IsTruncated
        ? response.NextContinuationToken
        : undefined;
    } while (continuationToken);

    const sites: SiteMetadata[] = await Promise.all(
      Array.from(siteInfo.entries()).map(async ([slug, info]) => {
        const fallbackCreated = info.latest.toISOString();
        const manifestKey = `sites/${slug}/_shipdrop.json`;
        if (manifestKeys.has(manifestKey)) {
          try {
            const response = await client.send(
              new GetObjectCommand({ Bucket: config.bucket, Key: manifestKey })
            );
            const text = await readBodyAsString(response.Body);
            const parsed = JSON.parse(text) as Partial<SiteMetadata>;
            const versions = normalizeVersionList(parsed.versions).map((v) => ({
              ...v,
              publicUrl:
                v.publicUrl || computeVersionPublicUrl(config, slug, v.id),
            }));
            const result: SiteMetadata = {
              slug,
              createdAt:
                typeof parsed.createdAt === 'string' && parsed.createdAt
                  ? parsed.createdAt
                  : fallbackCreated,
              updatedAt:
                typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
              fileCount:
                typeof parsed.fileCount === 'number'
                  ? parsed.fileCount
                  : Math.max(0, info.count - 1),
              envKeys: Array.isArray(parsed.envKeys)
                ? parsed.envKeys.map(String)
                : parsed.envVars && typeof parsed.envVars === 'object' && !Array.isArray(parsed.envVars)
                  ? Object.keys(parsed.envVars as Record<string, unknown>).sort()
                  : [],
              totalBytes:
                typeof parsed.totalBytes === 'number'
                  ? parsed.totalBytes
                  : info.bytes,
              publicUrl:
                typeof parsed.publicUrl === 'string' && parsed.publicUrl
                  ? ensureIndexHtmlUrl(parsed.publicUrl)
                  : computePublicUrl(config, slug),
            };
            if (versions.length > 0) {
              result.versions = versions;
              result.versionCount = versions.length;
              result.activeVersion =
                typeof parsed.activeVersion === 'string' && parsed.activeVersion
                  ? parsed.activeVersion
                  : versions[0].id;
            }
            const github = normalizeGithubLink(parsed.github);
            if (github) result.github = github;
            return result;
          } catch {
            // Fall through to graceful fallback below.
          }
        }
        return {
          slug,
          createdAt: fallbackCreated,
          fileCount: info.count,
          envKeys: [],
          totalBytes: info.bytes,
          publicUrl: computePublicUrl(config, slug),
        };
      })
    );

    sites.sort((a, b) => {
      const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      if (diff !== 0 && !Number.isNaN(diff)) return diff;
      return a.slug.localeCompare(b.slug);
    });
    return sites;
  } finally {
    client.destroy();
  }
}

export async function deleteSite(
  config: StorageConfig,
  slug: string
): Promise<DeleteResult> {
  const client = createS3Client(config);
  try {
    const prefix = `sites/${slug}/`;
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const response = await client.send(
        new ListObjectsV2Command({
          Bucket: config.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        })
      );
      for (const obj of response.Contents ?? []) {
        if (obj.Key) keys.push(obj.Key);
      }
      continuationToken = response.IsTruncated
        ? response.NextContinuationToken
        : undefined;
    } while (continuationToken);

    if (keys.length === 0) {
      return { ok: true, slug, deletedCount: 0 };
    }

    let deletedCount = 0;
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      try {
        await client.send(
          new DeleteObjectsCommand({
            Bucket: config.bucket,
            Delete: {
              Objects: batch.map((Key) => ({ Key })),
              Quiet: false,
            },
          })
        );
        deletedCount += batch.length;
      } catch {
        // Fall back to individual deletes if batch delete is unsupported.
        for (const key of batch) {
          await client.send(
            new DeleteObjectCommand({ Bucket: config.bucket, Key: key })
          );
          deletedCount += 1;
        }
      }
    }

    return { ok: true, slug, deletedCount };
  } finally {
    client.destroy();
  }
}

/**
 * Rename a deployed site by copying all objects under `sites/<oldSlug>/` to
 * `sites/<newSlug>/` and updating the manifest. Old objects are deleted only
 * after every new object has been written successfully.
 */
export async function renameSite(
  config: StorageConfig,
  oldSlug: string,
  newSlug: string
): Promise<RenameResult> {
  const client = createS3Client(config);
  const bucket = config.bucket;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const oldPrefix = `sites/${oldSlug}/`;
  const newPrefix = `sites/${newSlug}/`;

  try {
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const response = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: oldPrefix,
          ContinuationToken: continuationToken,
        })
      );
      for (const obj of response.Contents ?? []) {
        if (obj.Key && obj.Key.startsWith(oldPrefix)) keys.push(obj.Key);
      }
      continuationToken = response.IsTruncated
        ? response.NextContinuationToken
        : undefined;
    } while (continuationToken);

    if (keys.length === 0) {
      throw new SiteNotFoundError(oldSlug);
    }

    const targetCheck = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: newPrefix,
        MaxKeys: 1,
      })
    );
    if ((targetCheck.Contents ?? []).length > 0) {
      const suggestedSlug = await generateUniqueSlug(client, bucket, newSlug);
      throw new SiteConflictError(newSlug, suggestedSlug);
    }

    const updatedAt = new Date().toISOString();
    const publicUrl = computePublicUrl(config, newSlug);
    let movedCount = 0;

    for (const key of keys) {
      const rest = key.slice(oldPrefix.length);
      if (!rest) continue;
      const object = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key })
      );
      let bodyBytes = await readBodyAsBytes(object.Body);
      const contentType = object.ContentType || 'application/octet-stream';
      const cacheControl = object.CacheControl;

      if (rest === '_shipdrop.json') {
        try {
          const manifest = JSON.parse(decoder.decode(bodyBytes)) as Record<string, unknown>;
          if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
            const rawVersions = Array.isArray(manifest.versions)
              ? (manifest.versions as Array<Record<string, unknown>>)
              : undefined;
            const versions = rawVersions?.map((v) => {
              const id = typeof v.id === 'string' ? v.id : String(v.number ?? 1);
              return {
                ...v,
                publicUrl:
                  typeof v.id === 'string'
                    ? computeVersionPublicUrl(config, newSlug, v.id)
                    : computeVersionPublicUrl(config, newSlug, `v${id}`),
              };
            });
            const updated: Record<string, unknown> = {
              ...manifest,
              slug: newSlug,
              publicUrl,
              updatedAt,
            };
            if (
              manifest.envVars &&
              typeof manifest.envVars === 'object' &&
              !Array.isArray(manifest.envVars)
            ) {
              updated.envVars = manifest.envVars;
              updated.envKeys = Object.keys(
                manifest.envVars as Record<string, unknown>
              ).sort();
            }
            if (versions) updated.versions = versions;
            bodyBytes = encoder.encode(JSON.stringify(updated, null, 2));
          }
        } catch {
          // Keep the original manifest bytes if they are not valid JSON.
        }
      } else if (rest.endsWith('_shipdrop_preview.json')) {
        try {
          const meta = JSON.parse(decoder.decode(bodyBytes)) as Record<string, unknown>;
          if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
            const id = typeof meta.id === 'string' ? meta.id : 'preview';
            const updated = {
              ...meta,
              slug: newSlug,
              publicUrl: computePreviewPublicUrl(config, newSlug, id),
              updatedAt,
            };
            bodyBytes = encoder.encode(JSON.stringify(updated, null, 2));
          }
        } catch {
          // Keep the original preview metadata bytes if invalid JSON.
        }
      }

      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: newPrefix + rest,
          Body: bodyBytes,
          ContentType: contentType,
          CacheControl: cacheControl,
        })
      );
      movedCount += 1;
    }

    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      try {
        await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: {
              Objects: batch.map((Key) => ({ Key })),
              Quiet: false,
            },
          })
        );
      } catch {
        for (const key of batch) {
          await client.send(
            new DeleteObjectCommand({ Bucket: bucket, Key: key })
          );
        }
      }
    }

    return {
      ok: true,
      oldSlug,
      slug: newSlug,
      publicUrl,
      movedCount,
      updatedAt,
    };
  } finally {
    client.destroy();
  }
}

function isSafeVersionId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id);
}

async function listLegacyLiveFiles(
  client: S3ClientType,
  bucket: string,
  slug: string
): Promise<{ count: number; bytes: number }> {
  const keys = await listAllKeys(client, bucket, `sites/${slug}/`);
  let count = 0;
  let bytes = 0;
  for (const key of keys) {
    const relative = key.slice(`sites/${slug}/`.length);
    if (!isRootLiveObject(relative)) continue;
    count += 1;
  }
  return { count, bytes };
}

export async function listSiteVersions(
  config: StorageConfig,
  slug: string
): Promise<ListVersionsResult> {
  const client = createS3Client(config);
  const bucket = config.bucket;
  try {
    const manifest = await readSiteManifest(client, bucket, slug);
    let versions = normalizeVersionList(manifest?.versions);

    if (versions.length === 0) {
      const allKeys = await listAllKeys(client, bucket, `sites/${slug}/`);
      const rootKeys = allKeys.filter((key) =>
        isRootLiveObject(key.slice(`sites/${slug}/`.length))
      );
      if (rootKeys.length === 0) {
        throw new SiteNotFoundError(slug);
      }
      const legacyCount =
        typeof manifest?.fileCount === 'number'
          ? manifest.fileCount
          : rootKeys.length;
      const legacyBytes =
        typeof manifest?.totalBytes === 'number'
          ? manifest.totalBytes
          : 0;
      const legacy: SiteVersion = {
        id: 'v1',
        number: 1,
        createdAt:
          typeof manifest?.createdAt === 'string' && manifest.createdAt
            ? manifest.createdAt
            : new Date().toISOString(),
        fileCount: legacyCount,
        totalBytes: legacyBytes,
        envKeys: Array.isArray(manifest?.envKeys)
          ? manifest.envKeys.map(String)
          : [],
        source: 'upload',
        note: 'Legacy deployment',
        publicUrl: computeVersionPublicUrl(config, slug, 'v1'),
      };
      versions = [legacy];
    }

    const activeVersion =
      typeof manifest?.activeVersion === 'string' &&
      manifest.activeVersion &&
      versions.some((v) => v.id === manifest.activeVersion)
        ? manifest.activeVersion
        : versions[0]?.id ?? null;

    return { ok: true, slug, activeVersion, versions };
  } finally {
    client.destroy();
  }
}

export async function activateSiteVersion(
  config: StorageConfig,
  slug: string,
  versionId: string
): Promise<ActivateVersionResult> {
  if (!isSafeVersionId(versionId)) {
    throw new VersionNotFoundError(slug, versionId);
  }
  const client = createS3Client(config);
  const bucket = config.bucket;
  try {
    const versionPrefix = `sites/${slug}/versions/${versionId}/`;
    const versionKeys = await listAllKeys(client, bucket, versionPrefix);
    if (versionKeys.length === 0) {
      throw new VersionNotFoundError(slug, versionId);
    }

    const copiedRootKeys = new Set<string>();
    for (const key of versionKeys) {
      const relative = key.slice(versionPrefix.length);
      if (!relative) continue;
      const object = await getObjectBytes(client, bucket, key);
      if (!object) continue;
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: `sites/${slug}/${relative}`,
          Body: object.body,
          ContentType: object.contentType,
          CacheControl: object.cacheControl || getCacheControl(relative),
        })
      );
      copiedRootKeys.add(`sites/${slug}/${relative}`);
    }

    // Remove stale live root files, never touching versions/, previews/ or manifest.
    const rootKeys = await listAllKeys(client, bucket, `sites/${slug}/`);
    const stale = rootKeys.filter((key) => {
      const relative = key.slice(`sites/${slug}/`.length);
      return isRootLiveObject(relative) && !copiedRootKeys.has(key);
    });
    await deleteAllKeys(client, bucket, stale);

    const existingManifest = await readSiteManifest(client, bucket, slug);
    let versions = normalizeVersionList(existingManifest?.versions);
    if (versions.length === 0) {
      versions = [
        {
          id: versionId,
          number: 1,
          createdAt: new Date().toISOString(),
          fileCount: copiedRootKeys.size,
          totalBytes: 0,
          envKeys: [],
          source: 'upload',
          publicUrl: computeVersionPublicUrl(config, slug, versionId),
        },
      ];
    }
    if (!versions.some((v) => v.id === versionId)) {
      throw new VersionNotFoundError(slug, versionId);
    }
    const target = versions.find((v) => v.id === versionId)!;
    const updatedAt = new Date().toISOString();
    const publicUrl = computePublicUrl(config, slug);
    const manifest: SiteMetadata = {
      slug,
      createdAt:
        typeof existingManifest?.createdAt === 'string' && existingManifest.createdAt
          ? existingManifest.createdAt
          : target.createdAt,
      updatedAt,
      fileCount: target.fileCount,
      envKeys:
        Array.isArray(existingManifest?.envKeys) && existingManifest!.envKeys!.length > 0
          ? existingManifest!.envKeys!.map(String)
          : target.envKeys,
      ...(existingManifest?.envVars &&
      typeof existingManifest.envVars === 'object' &&
      !Array.isArray(existingManifest.envVars)
        ? { envVars: existingManifest.envVars }
        : {}),
      totalBytes: target.totalBytes,
      publicUrl,
      activeVersion: versionId,
      versionCount: versions.length,
      versions,
    };
    await writeManifest(client, bucket, slug, manifest);

    return {
      ok: true,
      slug,
      activeVersion: versionId,
      publicUrl,
      versions,
    };
  } finally {
    client.destroy();
  }
}

export async function deleteSiteVersion(
  config: StorageConfig,
  slug: string,
  versionId: string
): Promise<DeleteVersionResult> {
  if (!isSafeVersionId(versionId)) {
    throw new VersionNotFoundError(slug, versionId);
  }
  const client = createS3Client(config);
  const bucket = config.bucket;
  try {
    const manifest = await readSiteManifest(client, bucket, slug);
    const versions = normalizeVersionList(manifest?.versions);
    const activeVersion =
      typeof manifest?.activeVersion === 'string'
        ? manifest.activeVersion
        : versions[0]?.id;
    const versionPrefix = `sites/${slug}/versions/${versionId}/`;
    const keys = await listAllKeys(client, bucket, versionPrefix);
    const known = versions.find((v) => v.id === versionId);
    if (!known && keys.length === 0) {
      throw new VersionNotFoundError(slug, versionId);
    }
    if (activeVersion === versionId) {
      throw new VersionActiveError();
    }
    const deletedCount = await deleteAllKeys(client, bucket, keys);
    const remaining = versions.filter((v) => v.id !== versionId);
    if (manifest) {
      const updatedAt = new Date().toISOString();
      const nextManifest: SiteMetadata = {
        slug,
        createdAt:
          typeof manifest.createdAt === 'string' && manifest.createdAt
            ? manifest.createdAt
            : updatedAt,
        updatedAt,
        fileCount:
          typeof manifest.fileCount === 'number' ? manifest.fileCount : 0,
        envKeys: Array.isArray(manifest.envKeys) ? manifest.envKeys.map(String) : [],
        ...(manifest.envVars &&
        typeof manifest.envVars === 'object' &&
        !Array.isArray(manifest.envVars)
          ? { envVars: manifest.envVars }
          : {}),
        totalBytes:
          typeof manifest.totalBytes === 'number' ? manifest.totalBytes : 0,
        publicUrl:
          typeof manifest.publicUrl === 'string' && manifest.publicUrl
            ? manifest.publicUrl
            : computePublicUrl(config, slug),
        activeVersion,
        versionCount: remaining.length,
        versions: remaining,
      };
      await writeManifest(client, bucket, slug, nextManifest);
    }
    return {
      ok: true,
      slug,
      deletedVersionId: versionId,
      deletedCount,
      versions: remaining,
    };
  } finally {
    client.destroy();
  }
}

export interface DeployPreviewInput {
  slug: string;
  previewId: string;
  files: NormalizedFile[];
  env: Record<string, string>;
  branch?: string;
  prNumber?: number;
  commitSha?: string;
}

export async function deployPreview(
  config: StorageConfig,
  input: DeployPreviewInput
): Promise<SitePreview> {
  const previewId = sanitizeSlugClient(input.previewId);
  if (!previewId) {
    throw new StorageConfigError('previewId contains no valid characters');
  }
  const client = createS3Client(config);
  const bucket = config.bucket;
  const slug = input.slug;
  const env = input.env ?? {};
  const now = new Date().toISOString();
  const encoder = new TextEncoder();
  try {
    const prefix = `sites/${slug}/previews/${previewId}/`;
    const metaKey = `${prefix}_shipdrop_preview.json`;
    let existing: Partial<SitePreview> | null = null;
    const existingObj = await getObjectBytes(client, bucket, metaKey);
    if (existingObj) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(existingObj.body));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existing = parsed as Partial<SitePreview>;
        }
      } catch {
        existing = null;
      }
    }

    const fileMap = buildFileMap(input.files, env);
    let totalBytes = 0;
    for (const data of fileMap.values()) totalBytes += data.byteLength;
    await putFileMap(client, bucket, prefix, fileMap);

    const keys = await listAllKeys(client, bucket, prefix);
    const keep = new Set(
      Array.from(fileMap.keys())
        .map((path) => `${prefix}${path}`)
        .concat([metaKey])
    );
    const stale = keys.filter((key) => !keep.has(key));
    await deleteAllKeys(client, bucket, stale);

    const preview: SitePreview = {
      id: previewId,
      slug,
      createdAt:
        typeof existing?.createdAt === 'string' && existing.createdAt
          ? existing.createdAt
          : now,
      updatedAt: existing ? now : undefined,
      fileCount: fileMap.size,
      totalBytes,
      branch: input.branch,
      prNumber: input.prNumber,
      commitSha: input.commitSha,
      publicUrl: computePreviewPublicUrl(config, slug, previewId),
    };
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: metaKey,
        Body: encoder.encode(JSON.stringify(preview, null, 2)),
        ContentType: 'application/json; charset=utf-8',
        CacheControl: 'no-cache',
      })
    );
    return preview;
  } finally {
    client.destroy();
  }
}

export async function registerGitHubSite(
  config: StorageConfig,
  input: RegisterGitHubSiteInput
): Promise<RegisterGitHubSiteResult> {
  const client = createS3Client(config);
  const bucket = config.bucket;
  let slug = sanitizeSlugClient(input.slug);
  if (!slug) {
    throw new StorageConfigError('slug contains no valid characters');
  }
  const encoder = new TextEncoder();
  try {
    const exists = await slugPrefixExists(client, bucket, slug);
    if (exists) {
      if (input.autoResolveSlug) {
        slug = await generateUniqueSlug(client, bucket, slug);
      } else {
        const suggestedSlug = await generateUniqueSlug(client, bucket, slug);
        throw new SiteConflictError(slug, suggestedSlug);
      }
    }

    const createdAt = new Date().toISOString();
    const publicUrl = computePublicUrl(config, slug);
    const repoLabel = escapeHtml(input.github.fullName);
    const placeholder = [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8" />',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      `  <title>${repoLabel} | ShipDrop</title>`,
      '  <style>',
      '    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #070b11; color: #e7eef7; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }',
      '    .card { max-width: 440px; margin: 24px; padding: 28px; border: 1px solid #1c2838; border-radius: 16px; background: #0f1621; }',
      '    h1 { margin: 0 0 8px; font-size: 18px; }',
      '    p { margin: 0; color: #8798ad; font-size: 14px; line-height: 1.5; }',
      '    code { color: #67e8f9; }',
      '  </style>',
      '</head>',
      '<body>',
      '  <main class="card">',
      `    <h1>Building via GitHub Actions...</h1>`,
      `    <p>ShipDrop is deploying <code>${repoLabel}</code>. This page updates when the workflow finishes.</p>`,
      '  </main>',
      '</body>',
      '</html>',
      '',
    ].join('\n');
    const placeholderBytes = encoder.encode(placeholder);

    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: `sites/${slug}/index.html`,
        Body: placeholderBytes,
        ContentType: 'text/html; charset=utf-8',
        CacheControl: 'no-cache',
      })
    );

    const existingManifest = await readSiteManifest(client, bucket, slug);
    const preservedEnvVars =
      existingManifest?.envVars &&
      typeof existingManifest.envVars === 'object' &&
      !Array.isArray(existingManifest.envVars)
        ? existingManifest.envVars
        : undefined;
    const manifest: SiteMetadata = {
      slug,
      createdAt,
      updatedAt: createdAt,
      fileCount: 1,
      envKeys: preservedEnvVars
        ? Object.keys(preservedEnvVars).sort()
        : Array.isArray(existingManifest?.envKeys)
          ? existingManifest!.envKeys!.map(String)
          : [],
      ...(preservedEnvVars ? { envVars: preservedEnvVars } : {}),
      totalBytes: placeholderBytes.byteLength,
      publicUrl,
      github: input.github,
    };
    await writeManifest(client, bucket, slug, manifest);

    return {
      ok: true,
      slug,
      publicUrl,
      createdAt,
      github: input.github,
    };
  } finally {
    client.destroy();
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSlugClient(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '');
}

export async function listPreviews(
  config: StorageConfig,
  slug: string
): Promise<SitePreview[]> {
  const client = createS3Client(config);
  const bucket = config.bucket;
  const prefix = `sites/${slug}/previews/`;
  try {
    const keys = await listAllKeys(client, bucket, prefix);
    if (keys.length === 0) return [];
    const byId = new Map<string, { keys: string[] }>();
    for (const key of keys) {
      const rest = key.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) continue;
      const id = rest.slice(0, slash);
      const entry = byId.get(id) ?? { keys: [] };
      entry.keys.push(key);
      byId.set(id, entry);
    }
    const previews: SitePreview[] = [];
    for (const [id, info] of byId) {
      const metaKey = `${prefix}${id}/_shipdrop_preview.json`;
      let preview: SitePreview | null = null;
      const metaObj = await getObjectBytes(client, bucket, metaKey);
      if (metaObj) {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(metaObj.body));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            preview = {
              id: typeof parsed.id === 'string' ? parsed.id : id,
              slug,
              createdAt:
                typeof parsed.createdAt === 'string'
                  ? parsed.createdAt
                  : new Date().toISOString(),
              updatedAt:
                typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
              fileCount:
                typeof parsed.fileCount === 'number'
                  ? parsed.fileCount
                  : Math.max(0, info.keys.length - 1),
              totalBytes:
                typeof parsed.totalBytes === 'number' ? parsed.totalBytes : 0,
              branch: typeof parsed.branch === 'string' ? parsed.branch : undefined,
              prNumber:
                typeof parsed.prNumber === 'number' ? parsed.prNumber : undefined,
              commitSha:
                typeof parsed.commitSha === 'string' ? parsed.commitSha : undefined,
              publicUrl: computePreviewPublicUrl(config, slug, id),
            };
          }
        } catch {
          preview = null;
        }
      }
      if (!preview) {
        preview = {
          id,
          slug,
          createdAt: new Date().toISOString(),
          fileCount: Math.max(0, info.keys.length - 1),
          totalBytes: 0,
          publicUrl: computePreviewPublicUrl(config, slug, id),
        };
      }
      previews.push(preview);
    }
    previews.sort((a, b) => {
      const at = Date.parse(a.updatedAt || a.createdAt);
      const bt = Date.parse(b.updatedAt || b.createdAt);
      if (Number.isNaN(at) || Number.isNaN(bt)) return b.id.localeCompare(a.id);
      return bt - at;
    });
    return previews;
  } finally {
    client.destroy();
  }
}

export async function deletePreview(
  config: StorageConfig,
  slug: string,
  previewId: string
): Promise<DeletePreviewResult> {
  const safeId = sanitizeSlugClient(previewId);
  if (!safeId) {
    throw new StorageConfigError('previewId contains no valid characters');
  }
  const client = createS3Client(config);
  const bucket = config.bucket;
  try {
    const prefix = `sites/${slug}/previews/${safeId}/`;
    const keys = await listAllKeys(client, bucket, prefix);
    const deletedCount = await deleteAllKeys(client, bucket, keys);
    return { ok: true, slug, previewId: safeId, deletedCount };
  } finally {
    client.destroy();
  }
}
