export interface StorageConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  publicBaseUrl?: string;
}

export interface SiteMetadata {
  slug: string;
  createdAt: string;
  fileCount: number;
  envKeys: string[];
  totalBytes: number;
  publicUrl: string;
  updatedAt?: string;
  spa?: boolean;
}

export interface DeployResult {
  ok: true;
  slug: string;
  publicUrl: string;
  fileCount: number;
  totalBytes: number;
  envKeys: string[];
  createdAt: string;
}

export interface NormalizedFile {
  path: string;
  data: Uint8Array;
}

export interface InputFile {
  path: string;
  data: Uint8Array;
}

export interface TestConnectionResult {
  ok: true;
  bucket: string;
  endpoint: string;
}

export interface DeleteResult {
  ok: true;
  slug: string;
  deletedCount: number;
}

export interface ListSitesResult {
  ok: true;
  sites: SiteMetadata[];
}

export interface RenameResult {
  ok: true;
  oldSlug: string;
  slug: string;
  publicUrl: string;
  movedCount: number;
  updatedAt: string;
}
