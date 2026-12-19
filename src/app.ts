import { Hono } from 'hono';
import { UI_HTML } from './ui.js';
import {
  deleteSite,
  deploySite,
  formatStorageError,
  listSites,
  StorageConfigError,
  testConnection,
  validateStorageConfig,
} from './lib/s3.js';
import {
  generateSlug,
  normalizeFiles,
  NormalizeError,
  sanitizeSlug,
} from './lib/normalize.js';
import type { InputFile, StorageConfig } from './lib/types.js';

type JsonObject = Record<string, unknown>;

function jsonError(message: string, status: number) {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function readJsonBody(request: Request): Promise<JsonObject> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new StorageConfigError('Invalid JSON body');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new StorageConfigError('JSON body must be an object');
  }
  return body as JsonObject;
}

function parseStorageConfig(raw: unknown): StorageConfig {
  const error = validateStorageConfig(raw);
  if (error) throw new StorageConfigError(error);
  const c = raw as Record<string, unknown>;
  return {
    endpoint: typeof c.endpoint === 'string' ? c.endpoint : undefined,
    region: String(c.region).trim(),
    bucket: String(c.bucket).trim(),
    accessKeyId: String(c.accessKeyId).trim(),
    secretAccessKey: String(c.secretAccessKey),
    forcePathStyle:
      typeof c.forcePathStyle === 'boolean' ? c.forcePathStyle : undefined,
    publicBaseUrl:
      typeof c.publicBaseUrl === 'string' ? c.publicBaseUrl : undefined,
  };
}

function parseEnv(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null || raw === '') return {};
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new StorageConfigError('env must be valid JSON');
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new StorageConfigError('env must be a JSON object');
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const trimmedKey = key.trim();
    if (!trimmedKey) {
      throw new StorageConfigError('env keys must not be empty');
    }
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      result[trimmedKey] = String(val);
    } else if (val === null || val === undefined) {
      result[trimmedKey] = '';
    } else {
      throw new StorageConfigError(`env value for ${trimmedKey} must be a string`);
    }
  }
  return result;
}

interface UploadedFileLike {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function isFileLike(value: unknown): value is UploadedFileLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === 'function' &&
    typeof (value as { name?: unknown }).name === 'string'
  );
}

const app = new Hono();

app.get('/', (c) => {
  return c.html(UI_HTML);
});

app.get('/health', (c) => {
  return c.json({
    ok: true,
    service: 'shipdrop',
    timestamp: new Date().toISOString(),
  });
});

app.post('/api/test-connection', async (c) => {
  try {
    const body = await readJsonBody(c.req.raw);
    const config = parseStorageConfig(body.config);
    const result = await testConnection(config);
    return c.json(result);
  } catch (error) {
    if (error instanceof StorageConfigError) {
      return jsonError(error.message, 400);
    }
    return jsonError(formatStorageError(error), 502);
  }
});

app.post('/api/deploy', async (c) => {
  try {
    let form: Awaited<ReturnType<typeof c.req.raw.formData>>;
    try {
      form = await c.req.raw.formData();
    } catch {
      return jsonError('Expected multipart/form-data body', 400);
    }

    const configField = form.get('config');
    if (typeof configField !== 'string' || !configField.trim()) {
      return jsonError('Missing config field', 400);
    }
    let configRaw: unknown;
    try {
      configRaw = JSON.parse(configField);
    } catch {
      return jsonError('config must be valid JSON', 400);
    }
    const config = parseStorageConfig(configRaw);

    const slugField = form.get('slug');
    let slug: string;
    if (typeof slugField === 'string' && slugField.trim() !== '') {
      slug = sanitizeSlug(slugField);
      if (!slug) {
        return jsonError('slug contains no valid characters', 400);
      }
    } else {
      slug = generateSlug();
    }

    const env = parseEnv(form.get('env') ?? undefined);

    const uploaded = form
      .getAll('files')
      .filter(isFileLike) as unknown as UploadedFileLike[];
    if (uploaded.length === 0) {
      return jsonError('At least one file is required', 400);
    }

    let paths: string[] | null = null;
    const pathsField = form.get('paths');
    if (typeof pathsField === 'string' && pathsField.trim() !== '') {
      let parsedPaths: unknown;
      try {
        parsedPaths = JSON.parse(pathsField);
      } catch {
        return jsonError('paths must be valid JSON', 400);
      }
      if (
        !Array.isArray(parsedPaths) ||
        parsedPaths.some((p) => typeof p !== 'string')
      ) {
        return jsonError('paths must be an array of strings', 400);
      }
      paths = parsedPaths as string[];
    }

    const inputFiles: InputFile[] = [];
    for (let i = 0; i < uploaded.length; i++) {
      const file = uploaded[i];
      const path = paths?.[i] ?? file.name;
      const data = new Uint8Array(await file.arrayBuffer());
      inputFiles.push({ path, data });
    }

    let normalized;
    try {
      normalized = normalizeFiles(inputFiles);
    } catch (error) {
      if (error instanceof NormalizeError) {
        return jsonError(error.message, 400);
      }
      throw error;
    }

    const result = await deploySite(config, {
      slug,
      files: normalized,
      env,
    });
    return c.json(result);
  } catch (error) {
    if (error instanceof StorageConfigError) {
      return jsonError(error.message, 400);
    }
    return jsonError(formatStorageError(error), 502);
  }
});

app.post('/api/sites', async (c) => {
  try {
    const body = await readJsonBody(c.req.raw);
    const config = parseStorageConfig(body.config);
    const sites = await listSites(config);
    return c.json({ ok: true, sites });
  } catch (error) {
    if (error instanceof StorageConfigError) {
      return jsonError(error.message, 400);
    }
    return jsonError(formatStorageError(error), 502);
  }
});

app.post('/api/sites/:slug/delete', async (c) => {
  try {
    const body = await readJsonBody(c.req.raw);
    const config = parseStorageConfig(body.config);
    const slugParam = c.req.param('slug');
    const slug = sanitizeSlug(slugParam);
    if (!slug || slug !== slugParam) {
      return jsonError('Invalid slug', 400);
    }
    const result = await deleteSite(config, slug);
    return c.json(result);
  } catch (error) {
    if (error instanceof StorageConfigError) {
      return jsonError(error.message, 400);
    }
    return jsonError(formatStorageError(error), 502);
  }
});

app.notFound((c) => jsonError('Not found', 404));

app.onError((error, c) => {
  console.error('Unhandled ShipDrop error:', error);
  return jsonError('Internal server error', 500);
});

export { app };
export default app;
