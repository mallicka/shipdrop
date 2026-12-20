export interface StorageConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  publicBaseUrl?: string;
}

export interface SiteVersion {
  id: string;
  number: number;
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  envKeys: string[];
  source?: 'upload' | 'github';
  note?: string;
  commitSha?: string;
  publicUrl: string;
}

export interface SitePreview {
  id: string;
  slug: string;
  createdAt: string;
  updatedAt?: string;
  fileCount: number;
  totalBytes: number;
  branch?: string;
  prNumber?: number;
  commitSha?: string;
  publicUrl: string;
}

export interface GitHubSiteLink {
  owner: string;
  repo: string;
  fullName: string;
  branch: string;
  workflowPath?: string;
  framework?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDir?: string;
  enablePreviews?: boolean;
}

export interface SiteMetadata {
  slug: string;
  createdAt: string;
  fileCount: number;
  envKeys: string[];
  envVars?: Record<string, string>;
  totalBytes: number;
  publicUrl: string;
  updatedAt?: string;
  spa?: boolean;
  activeVersion?: string;
  versionCount?: number;
  versions?: SiteVersion[];
  github?: GitHubSiteLink;
}

export interface SiteEnvResult {
  ok: true;
  slug: string;
  envVars: Record<string, string>;
  envKeys: string[];
  count: number;
  updatedAt?: string;
}

export interface DeployResult {
  ok: true;
  slug: string;
  publicUrl: string;
  fileCount: number;
  totalBytes: number;
  envKeys: string[];
  createdAt: string;
  versionId?: string;
  activeVersion?: string;
  versionCount?: number;
  versions?: SiteVersion[];
  github?: GitHubSiteLink;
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

export interface ListVersionsResult {
  ok: true;
  slug: string;
  activeVersion: string | null;
  versions: SiteVersion[];
}

export interface ActivateVersionResult {
  ok: true;
  slug: string;
  activeVersion: string;
  publicUrl: string;
  versions: SiteVersion[];
}

export interface DeleteVersionResult {
  ok: true;
  slug: string;
  deletedVersionId: string;
  deletedCount: number;
  versions: SiteVersion[];
}

export interface DeletePreviewResult {
  ok: true;
  slug: string;
  previewId: string;
  deletedCount: number;
}
