/**
 * In-process S3-compatible HTTP mock server for tests and local checks.
 * Supports HeadBucket, ListObjectsV2, PutObject, GetObject, HeadObject,
 * DeleteObject and DeleteObjects on a single bucket using path-style URLs.
 */

export interface StoredObject {
  body: Uint8Array;
  contentType: string;
  cacheControl: string;
  etag: string;
  lastModified: Date;
}

export interface MockS3Options {
  bucket?: string;
  accessKeyId?: string;
}

export interface MockS3Server {
  endpoint: string;
  port: number;
  bucket: string;
  objects: Map<string, StoredObject>;
  getObject(key: string): StoredObject | undefined;
  putObject(key: string, data: Uint8Array | string, contentType?: string): void;
  listKeys(): string[];
  stop(): void;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function xmlResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'application/xml',
      ...headers,
    },
  });
}

function errorXml(code: string, message: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${xmlEscape(code)}</Code><Message>${xmlEscape(message)}</Message></Error>`;
}

export function startMockS3(options: MockS3Options = {}): MockS3Server {
  const bucketName = options.bucket ?? 'shipdrop';
  const accessKeyId = options.accessKeyId;
  const objects = new Map<string, StoredObject>();
  let counter = 0;

  const makeEtag = (data: Uint8Array) => {
    counter += 1;
    return `"${data.byteLength.toString(16)}-${counter.toString(16)}"`;
  };

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      let rawPath: string;
      try {
        rawPath = decodeURIComponent(url.pathname);
      } catch {
        return xmlResponse(400, errorXml('InvalidURI', 'Invalid URI'));
      }

      // Optional static access key check via SigV4 credential scope.
      if (accessKeyId) {
        const auth = req.headers.get('authorization') ?? '';
        if (auth.startsWith('AWS4-HMAC-SHA256') && !auth.includes(`Credential=${accessKeyId}/`)) {
          return xmlResponse(403, errorXml('InvalidAccessKeyId', 'Unknown access key'));
        }
      }

      const withoutLeading = rawPath.replace(/^\/+/, '');
      const firstSlash = withoutLeading.indexOf('/');
      const bucket = firstSlash === -1 ? withoutLeading : withoutLeading.slice(0, firstSlash);
      const key = firstSlash === -1 ? '' : withoutLeading.slice(firstSlash + 1);
      const method = req.method.toUpperCase();

      if (bucket !== bucketName) {
        if (method === 'HEAD') return new Response(null, { status: 404 });
        return xmlResponse(404, errorXml('NoSuchBucket', 'The specified bucket does not exist'));
      }

      // Bucket-level operations
      if (key === '') {
        if (method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: { 'x-amz-bucket-region': 'us-east-1' },
          });
        }
        if (method === 'GET') {
          const prefix = url.searchParams.get('prefix') ?? '';
          const maxKeys = Math.max(0, Number(url.searchParams.get('max-keys') ?? '1000') || 1000);
          const token = url.searchParams.get('continuation-token');
          const allKeys = Array.from(objects.keys())
            .filter((k) => k.startsWith(prefix))
            .sort();
          const start = token ? Math.max(0, Number(token) || 0) : 0;
          const slice = allKeys.slice(start, start + maxKeys);
          const truncated = start + maxKeys < allKeys.length;
          const nextToken = truncated ? String(start + maxKeys) : null;
          const contents = slice
            .map((k) => {
              const obj = objects.get(k)!;
              return (
                `<Contents>` +
                `<Key>${xmlEscape(k)}</Key>` +
                `<LastModified>${obj.lastModified.toISOString()}</LastModified>` +
                `<ETag>${xmlEscape(obj.etag)}</ETag>` +
                `<Size>${obj.body.byteLength}</Size>` +
                `<StorageClass>STANDARD</StorageClass>` +
                `</Contents>`
              );
            })
            .join('');
          const xml =
            `<?xml version="1.0" encoding="UTF-8"?>` +
            `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
            `<Name>${xmlEscape(bucket)}</Name>` +
            `<Prefix>${xmlEscape(prefix)}</Prefix>` +
            `<KeyCount>${slice.length}</KeyCount>` +
            `<MaxKeys>${maxKeys}</MaxKeys>` +
            `<IsTruncated>${truncated ? 'true' : 'false'}</IsTruncated>` +
            (nextToken ? `<NextContinuationToken>${xmlEscape(nextToken)}</NextContinuationToken>` : '') +
            contents +
            `</ListBucketResult>`;
          return xmlResponse(200, xml);
        }
        if (method === 'POST' && url.searchParams.has('delete')) {
          const bodyText = await req.text();
          const matches = Array.from(bodyText.matchAll(/<Key>([\s\S]*?)<\/Key>/g));
          const deleted: string[] = [];
          for (const match of matches) {
            const k = xmlUnescape(match[1]);
            if (objects.delete(k)) deleted.push(k);
          }
          const xml =
            `<?xml version="1.0" encoding="UTF-8"?>` +
            `<DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
            deleted.map((k) => `<Deleted><Key>${xmlEscape(k)}</Key></Deleted>`).join('') +
            `</DeleteResult>`;
          return xmlResponse(200, xml);
        }
        return xmlResponse(400, errorXml('InvalidRequest', 'Unsupported bucket operation'));
      }

      // Object-level operations
      if (method === 'PUT') {
        const data = new Uint8Array(await req.arrayBuffer());
        const contentType = req.headers.get('content-type') ?? 'application/octet-stream';
        const cacheControl = req.headers.get('cache-control') ?? '';
        const etag = makeEtag(data);
        objects.set(key, {
          body: data,
          contentType,
          cacheControl,
          etag,
          lastModified: new Date(),
        });
        return new Response(null, { status: 200, headers: { etag } });
      }

      if (method === 'GET' || method === 'HEAD') {
        const obj = objects.get(key);
        if (!obj) {
          if (method === 'HEAD') return new Response(null, { status: 404 });
          return xmlResponse(
            404,
            `<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message><Key>${xmlEscape(key)}</Key></Error>`
          );
        }
        const headers: Record<string, string> = {
          'content-type': obj.contentType,
          'content-length': String(obj.body.byteLength),
          etag: obj.etag,
          'last-modified': obj.lastModified.toUTCString(),
        };
        if (obj.cacheControl) headers['cache-control'] = obj.cacheControl;
        if (method === 'HEAD') return new Response(null, { status: 200, headers });
        return new Response(obj.body, { status: 200, headers });
      }

      if (method === 'DELETE') {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }

      return xmlResponse(405, errorXml('MethodNotAllowed', 'Method not allowed'));
    },
  });

  const endpoint = `http://127.0.0.1:${server.port}`;
  return {
    endpoint,
    port: server.port ?? 0,
    bucket: bucketName,
    objects,
    getObject(key: string) {
      return objects.get(key);
    },
    putObject(key: string, data: Uint8Array | string, contentType = 'application/octet-stream') {
      const body = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      objects.set(key, {
        body,
        contentType,
        cacheControl: '',
        etag: makeEtag(body),
        lastModified: new Date(),
      });
    },
    listKeys() {
      return Array.from(objects.keys()).sort();
    },
    stop() {
      server.stop(true);
    },
  };
}
