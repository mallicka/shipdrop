import Dexie, { type Table } from 'dexie';

export interface StorageProfile {
  id?: number;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  publicBaseUrl: string;
  updatedAt: string;
}

export interface Folder {
  id: string;
  name: string;
  color: string;
  order: number;
  createdAt: string;
}

export interface SiteMeta {
  slug: string;
  folderId?: string | null;
  githubOwner?: string;
  githubRepo?: string;
  branch?: string;
  framework?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDir?: string;
  enablePreviews?: boolean;
  updatedAt: string;
}

export interface BuildLog {
  id?: number;
  slug: string;
  runId: number | string;
  status: string;
  conclusion: string | null;
  createdAt: string;
  logs: unknown;
  htmlUrl: string;
}

export class ShipDropDb extends Dexie {
  profiles!: Table<StorageProfile, number>;
  folders!: Table<Folder, string>;
  siteMeta!: Table<SiteMeta, string>;
  buildLogs!: Table<BuildLog, number>;

  constructor() {
    super('shipdrop-v2');
    this.version(1).stores({
      profiles: '++id, name, updatedAt',
      folders: 'id, order, createdAt',
      siteMeta: 'slug, folderId, updatedAt',
      buildLogs: '++id, slug, runId, createdAt',
    });
  }
}

export const db = new ShipDropDb();

/** Storage configuration shape sent to the server with each request. */
export interface StorageConfigPayload {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  publicBaseUrl?: string;
}

export function profileToConfig(profile: StorageProfile): StorageConfigPayload {
  return {
    endpoint: profile.endpoint || undefined,
    region: profile.region,
    bucket: profile.bucket,
    accessKeyId: profile.accessKeyId,
    secretAccessKey: profile.secretAccessKey,
    forcePathStyle: profile.forcePathStyle,
    publicBaseUrl: profile.publicBaseUrl || undefined,
  };
}

const MIGRATION_FLAG = 'shipdrop-v2-migrated-from-legacy';

function readLegacyProfiles(): Promise<Array<Record<string, unknown>>> {
  if (typeof indexedDB === 'undefined') return Promise.resolve([]);
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: Array<Record<string, unknown>>) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let request: IDBOpenDBRequest;
    try {
      // Reference the legacy database name for one-time migration.
      request = indexedDB.open('shipdrop-db');
    } catch {
      done([]);
      return;
    }
    request.onupgradeneeded = () => {
      // Do not create stores in the legacy database.
      try {
        request.result.close();
      } catch {
        // Ignore.
      }
      done([]);
    };
    request.onerror = () => done([]);
    request.onblocked = () => done([]);
    request.onsuccess = () => {
      const legacy = request.result;
      try {
        if (!legacy.objectStoreNames.contains('profiles')) {
          legacy.close();
          done([]);
          return;
        }
        const tx = legacy.transaction('profiles', 'readonly');
        const store = tx.objectStore('profiles');
        const getAll = store.getAll();
        getAll.onsuccess = () => {
          legacy.close();
          done(Array.isArray(getAll.result) ? getAll.result : []);
        };
        getAll.onerror = () => {
          legacy.close();
          done([]);
        };
      } catch {
        try {
          legacy.close();
        } catch {
          // Ignore.
        }
        done([]);
      }
    };
  });
}

let migrationPromise: Promise<void> | null = null;

export function migrateLegacyProfiles(): Promise<void> {
  if (migrationPromise) return migrationPromise;
  migrationPromise = (async () => {
    if (typeof localStorage !== 'undefined') {
      try {
        if (localStorage.getItem(MIGRATION_FLAG) === '1') return;
      } catch {
        // Continue with migration attempt.
      }
    }
    try {
      const existingCount = await db.profiles.count();
      if (existingCount === 0) {
        const legacy = await readLegacyProfiles();
        if (legacy.length > 0) {
          const now = new Date().toISOString();
          const rows: StorageProfile[] = legacy.map((item, index) => ({
            name: String(item.name ?? `Imported Profile ${index + 1}`),
            endpoint: typeof item.endpoint === 'string' ? item.endpoint : '',
            region:
              typeof item.region === 'string' && item.region
                ? item.region
                : 'us-east-1',
            bucket: typeof item.bucket === 'string' ? item.bucket : '',
            accessKeyId:
              typeof item.accessKeyId === 'string' ? item.accessKeyId : '',
            secretAccessKey:
              typeof item.secretAccessKey === 'string'
                ? item.secretAccessKey
                : '',
            forcePathStyle: Boolean(item.forcePathStyle),
            publicBaseUrl:
              typeof item.publicBaseUrl === 'string' ? item.publicBaseUrl : '',
            updatedAt: now,
          }));
          await db.profiles.bulkAdd(rows);
        }
      }
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(MIGRATION_FLAG, '1');
        } catch {
          // Ignore quota/private mode failures.
        }
      }
    } catch {
      // Never block startup on a failed migration.
    }
  })();
  return migrationPromise;
}

export function newId(prefix: string): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return `${prefix}_${hex}`;
}
