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
  DeleteResult,
  DeployResult,
  NormalizedFile,
  SiteMetadata,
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

export function computePublicUrl(config: StorageConfig, slug: string): string {
  const publicBaseUrl = (config.publicBaseUrl ?? '').trim();
  if (publicBaseUrl) {
    return `${publicBaseUrl.replace(/\/+$/, '')}/sites/${slug}/`;
  }
  const endpoint = (config.endpoint ?? '').trim();
  if (endpoint && config.forcePathStyle !== false) {
    return `${endpoint.replace(/\/+$/, '')}/${config.bucket}/sites/${slug}/`;
  }
  return `https://${config.bucket}.s3.${config.region}.amazonaws.com/sites/${slug}/`;
}

/**
 * Create a stateless S3 client for a single request.
 */
export function createS3Client(config: StorageConfig): S3Client {
  const endpoint = (config.endpoint ?? '').trim();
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
}

export async function deploySite(
  config: StorageConfig,
  input: DeployInput
): Promise<DeployResult> {
  const client = createS3Client(config);
  const bucket = config.bucket;
  const slug = input.slug;
  const env = input.env ?? {};
  const createdAt = new Date().toISOString();
  const envKeys = Object.keys(env);
  const encoder = new TextEncoder();

  try {
    const fileMap = new Map<string, Uint8Array>();
    for (const file of input.files) {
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

    let totalBytes = 0;
    const uploads: Promise<unknown>[] = [];
    for (const [path, data] of fileMap) {
      totalBytes += data.byteLength;
      uploads.push(
        client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: `sites/${slug}/${path}`,
            Body: data,
            ContentType: getContentType(path),
            CacheControl: getCacheControl(path),
          })
        )
      );
    }

    await Promise.all(uploads);

    const publicUrl = computePublicUrl(config, slug);
    const manifest: SiteMetadata = {
      slug,
      createdAt,
      fileCount: fileMap.size,
      envKeys,
      totalBytes,
      publicUrl,
    };

    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: `sites/${slug}/_shipdrop.json`,
        Body: encoder.encode(JSON.stringify(manifest, null, 2)),
        ContentType: 'application/json; charset=utf-8',
        CacheControl: 'no-cache',
      })
    );

    return {
      ok: true,
      slug,
      publicUrl,
      fileCount: fileMap.size,
      totalBytes,
      envKeys,
      createdAt,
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
            return {
              slug,
              createdAt:
                typeof parsed.createdAt === 'string' && parsed.createdAt
                  ? parsed.createdAt
                  : fallbackCreated,
              fileCount:
                typeof parsed.fileCount === 'number'
                  ? parsed.fileCount
                  : Math.max(0, info.count - 1),
              envKeys: Array.isArray(parsed.envKeys)
                ? parsed.envKeys.map(String)
                : [],
              totalBytes:
                typeof parsed.totalBytes === 'number'
                  ? parsed.totalBytes
                  : info.bytes,
              publicUrl:
                typeof parsed.publicUrl === 'string' && parsed.publicUrl
                  ? parsed.publicUrl
                  : computePublicUrl(config, slug),
            };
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
