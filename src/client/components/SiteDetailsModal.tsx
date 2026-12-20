import { useCallback, useEffect, useState } from 'react';
import type { Folder, SiteMeta, StorageConfigPayload } from '../db';
import { DeployPanel, type DeployResultView } from './DeployPanel';
import { EnvVarsTab, type EnvVarsGithubLink } from './EnvVarsTab';
import { GitHubTab } from './GitHubTab';

interface SiteLike {
  slug: string;
  createdAt: string;
  fileCount: number;
  envKeys: string[];
  totalBytes: number;
  publicUrl: string;
  activeVersion?: string;
  versionCount?: number;
  github?: EnvVarsGithubLink;
}

interface VersionItem {
  id: string;
  number: number;
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  envKeys: string[];
  source?: string;
  note?: string;
  commitSha?: string;
  publicUrl: string;
}

interface PreviewItem {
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

interface SiteDetailsModalProps {
  site: SiteLike;
  meta: SiteMeta;
  config: StorageConfigPayload | null;
  folders: Folder[];
  onClose: () => void;
  onRenamed: (oldSlug: string, newSlug: string) => void;
  onDeleted: (slug: string) => void;
  onChanged: () => void;
  updateMeta: (slug: string, patch: Partial<SiteMeta>) => Promise<void>;
  toast: (message: string) => void;
}

type TabId = 'overview' | 'versions' | 'previews' | 'env' | 'github';

function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  return data;
}

export function SiteDetailsModal({
  site,
  meta,
  config,
  folders,
  onClose,
  onRenamed,
  onDeleted,
  onChanged,
  updateMeta,
  toast,
}: SiteDetailsModalProps) {
  const [tab, setTab] = useState<TabId>('overview');
  const [envCount, setEnvCount] = useState(site.envKeys?.length ?? 0);
  const [slug, setSlug] = useState(site.slug);
  const [renameInput, setRenameInput] = useState(site.slug);
  const [renameError, setRenameError] = useState('');
  const [status, setStatus] = useState('');
  const [statusKind, setStatusKind] = useState<'ok' | 'err' | 'info' | ''>('');

  const [versions, setVersions] = useState<VersionItem[]>([]);
  const [activeVersion, setActiveVersion] = useState(site.activeVersion || '');
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionBusy, setVersionBusy] = useState('');

  const [previews, setPreviews] = useState<PreviewItem[]>([]);
  const [previewsLoading, setPreviewsLoading] = useState(false);
  const [previewIdInput, setPreviewIdInput] = useState('');
  const [previewBranch, setPreviewBranch] = useState('');
  const [previewPr, setPreviewPr] = useState('');
  const [previewCommit, setPreviewCommit] = useState('');
  const [previewFiles, setPreviewFiles] = useState<File[]>([]);
  const [previewBusy, setPreviewBusy] = useState(false);

  useEffect(() => {
    setSlug(site.slug);
    setRenameInput(site.slug);
    setEnvCount(site.envKeys?.length ?? 0);
  }, [site.slug, site.envKeys]);

  const setMsg = (message: string, kind: 'ok' | 'err' | 'info' | '') => {
    setStatus(message);
    setStatusKind(kind);
  };

  const loadVersions = useCallback(async () => {
    if (!config) return;
    setVersionsLoading(true);
    try {
      const res = await fetch(`/api/sites/${encodeURIComponent(slug)}/versions/list`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      const data = await readJson<{ activeVersion: string | null; versions: VersionItem[] }>(res);
      setVersions(Array.isArray(data.versions) ? data.versions : []);
      setActiveVersion(data.activeVersion || '');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setVersionsLoading(false);
    }
  }, [config, slug]);

  const loadPreviews = useCallback(async () => {
    if (!config) return;
    setPreviewsLoading(true);
    try {
      const res = await fetch(`/api/sites/${encodeURIComponent(slug)}/previews/list`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      const data = await readJson<{ previews?: PreviewItem[] } & PreviewItem[]>(res);
      setPreviews(Array.isArray(data) ? data : Array.isArray(data.previews) ? data.previews : []);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setPreviewsLoading(false);
    }
  }, [config, slug]);

  useEffect(() => {
    if (tab === 'versions') void loadVersions();
    if (tab === 'previews') void loadPreviews();
  }, [tab, loadVersions, loadPreviews]);

  const proxyUrl = `${window.location.origin}/sites/${encodeURIComponent(slug)}/`;

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast('URL copied');
    } catch {
      toast('Could not copy to clipboard');
    }
  }

  async function renameSite() {
    if (!config) return;
    const next = renameInput.trim();
    if (!next) {
      setRenameError('Enter a new slug.');
      return;
    }
    if (next === slug) {
      setRenameError('New slug must be different from the current slug.');
      return;
    }
    setRenameError('');
    setMsg('Renaming site…', 'info');
    try {
      const res = await fetch(`/api/sites/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config, newSlug: next }),
      });
      const data = await readJson<{ slug: string }>(res);
      const oldSlug = slug;
      setSlug(data.slug);
      setRenameInput(data.slug);
      setMsg(`Renamed to ${data.slug}.`, 'ok');
      toast('Site renamed');
      onRenamed(oldSlug, data.slug);
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : String(err));
    }
  }

  async function deleteSite() {
    if (!config) return;
    if (!window.confirm(`Delete site "${slug}" and all of its versions and previews?`)) return;
    setMsg('Deleting site…', 'info');
    try {
      const res = await fetch(`/api/sites/${encodeURIComponent(slug)}/delete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      await readJson<{ ok: boolean }>(res);
      toast('Site deleted');
      onDeleted(slug);
      onClose();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    }
  }

  async function activateVersion(versionId: string) {
    if (!config) return;
    setVersionBusy(versionId);
    try {
      const res = await fetch(
        `/api/sites/${encodeURIComponent(slug)}/versions/${encodeURIComponent(versionId)}/activate`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config }),
        }
      );
      const data = await readJson<{ activeVersion: string; versions: VersionItem[] }>(res);
      setActiveVersion(data.activeVersion);
      setVersions(Array.isArray(data.versions) ? data.versions : versions);
      setMsg(`Activated ${data.activeVersion}.`, 'ok');
      toast(`Live version: ${data.activeVersion}`);
      onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setVersionBusy('');
    }
  }

  async function deleteVersion(versionId: string) {
    if (!config) return;
    if (!window.confirm(`Delete version "${versionId}"? This cannot be undone.`)) return;
    setVersionBusy(versionId);
    try {
      const res = await fetch(
        `/api/sites/${encodeURIComponent(slug)}/versions/${encodeURIComponent(versionId)}`,
        {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config }),
        }
      );
      const data = await readJson<{ versions: VersionItem[] }>(res);
      setVersions(Array.isArray(data.versions) ? data.versions : []);
      setMsg(`Deleted ${versionId}.`, 'ok');
      toast('Version deleted');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setVersionBusy('');
    }
  }

  async function uploadPreview() {
    if (!config) return;
    const previewId = previewIdInput.trim();
    if (!previewId) {
      setMsg('Enter a preview ID (for example pr-12).', 'err');
      return;
    }
    if (previewFiles.length === 0) {
      setMsg('Choose at least one file for the preview.', 'err');
      return;
    }
    const form = new FormData();
    form.append('config', JSON.stringify(config));
    form.append('paths', JSON.stringify(previewFiles.map((f) => f.name)));
    form.append('files', previewFiles[0], previewFiles[0].name);
    for (let i = 1; i < previewFiles.length; i++) {
      form.append('files', previewFiles[i], previewFiles[i].name);
    }
    if (previewBranch.trim()) form.append('branch', previewBranch.trim());
    if (previewPr.trim()) form.append('prNumber', previewPr.trim());
    if (previewCommit.trim()) form.append('commitSha', previewCommit.trim());
    setPreviewBusy(true);
    try {
      const res = await fetch(
        `/api/sites/${encodeURIComponent(slug)}/previews/${encodeURIComponent(previewId)}`,
        { method: 'POST', body: form }
      );
      await readJson<PreviewItem>(res);
      setMsg(`Preview ${previewId} uploaded.`, 'ok');
      toast('Preview deployed');
      setPreviewIdInput('');
      setPreviewFiles([]);
      await loadPreviews();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setPreviewBusy(false);
    }
  }

  async function deletePreviewItem(previewId: string) {
    if (!config) return;
    if (!window.confirm(`Delete preview "${previewId}"?`)) return;
    setPreviewBusy(true);
    try {
      const res = await fetch(
        `/api/sites/${encodeURIComponent(slug)}/previews/${encodeURIComponent(previewId)}`,
        {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config }),
        }
      );
      await readJson<{ ok: boolean }>(res);
      setMsg(`Deleted preview ${previewId}.`, 'ok');
      toast('Preview deleted');
      await loadPreviews();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setPreviewBusy(false);
    }
  }

  function onQuickDeployed(result: DeployResultView) {
    setActiveVersion(result.versionId || activeVersion);
    onChanged();
    if (tab === 'versions') void loadVersions();
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={`Site ${slug} details`}>
      <div className="modal">
        <div className="modal-head">
          <div>
            <h2>
              <span className="site-slug">{slug}</span>
            </h2>
            <div className="muted">
              {site.fileCount} files · {formatBytes(site.totalBytes)}
              {activeVersion ? ` · live ${activeVersion}` : ''}
            </div>
          </div>
          <button className="btn small ghost" type="button" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="tabs" role="tablist">
          {(
            [
              ['overview', 'Overview'],
              ['versions', 'Versions'],
              ['previews', 'Previews'],
              ['env', 'Env Vars'],
              ['github', 'GitHub & Build Logs'],
            ] as Array<[TabId, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`tab${tab === id ? ' active' : ''}`}
              onClick={() => {
                setTab(id);
                setMsg('', '');
              }}
            >
              {label}
              {id === 'env' && envCount > 0 ? (
                <span className="env-count-badge" aria-label={`${envCount} env vars`}>
                  {envCount}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        {status && <div className={`status ${statusKind}`} style={{ marginBottom: 12 }}>{status}</div>}

        {tab === 'overview' && (
          <div>
            <div className="list-rows">
              <div className="list-row">
                <div style={{ minWidth: 0 }}>
                  <div className="muted">Public site URL (ShipDrop proxy)</div>
                  <a href={proxyUrl} target="_blank" rel="noreferrer" style={{ wordBreak: 'break-all' }}>
                    {proxyUrl}
                  </a>
                </div>
                <div className="row">
                  <button className="btn small" type="button" onClick={() => copyUrl(proxyUrl)}>
                    Copy URL
                  </button>
                  <a className="btn small" href={proxyUrl} target="_blank" rel="noreferrer">
                    Open ↗
                  </a>
                </div>
              </div>
              <div className="list-row">
                <div style={{ minWidth: 0 }}>
                  <div className="muted">Direct R2 / S3 index.html</div>
                  <a href={site.publicUrl} target="_blank" rel="noreferrer" style={{ wordBreak: 'break-all' }}>
                    {site.publicUrl}
                  </a>
                </div>
                <div className="row">
                  <button className="btn small" type="button" onClick={() => copyUrl(site.publicUrl)}>
                    Copy Direct URL
                  </button>
                </div>
              </div>
            </div>

            <div className="grid-2 mt">
              <div className="field">
                <label htmlFor="renameSlug">Rename Slug</label>
                <div className="row">
                  <input
                    id="renameSlug"
                    type="text"
                    value={renameInput}
                    onChange={(e) => setRenameInput(e.target.value)}
                  />
                  <button className="btn small" type="button" onClick={renameSite}>
                    Rename
                  </button>
                </div>
                {renameError && <div className="status err">{renameError}</div>}
              </div>
              <div className="field">
                <label htmlFor="siteFolder">Folder</label>
                <select
                  id="siteFolder"
                  value={meta.folderId || ''}
                  onChange={(e) => {
                    void updateMeta(slug, { folderId: e.target.value || null });
                    toast('Folder updated');
                  }}
                >
                  <option value="">Unfiled</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="divider" />
            <h3>Quick Re-Deploy</h3>
            <p className="muted">Publish a new immutable version (vN) and immediately set it live.</p>
            <div className="mt-sm">
              <DeployPanel
                config={config}
                existingSlug={slug}
                compact
                onDeployed={onQuickDeployed}
                toast={toast}
              />
            </div>

            <div className="divider" />
            <div className="row-between">
              <div>
                <h3>Delete Site</h3>
                <p className="muted">Removes all versions, previews, and objects for {slug}.</p>
              </div>
              <button className="btn danger" type="button" onClick={deleteSite}>
                Delete Site
              </button>
            </div>
          </div>
        )}

        {tab === 'versions' && (
          <div>
            <div className="row-between">
              <div>
                <h3>Versions</h3>
                <p className="muted">Every deploy is an immutable snapshot. Roll back any time.</p>
              </div>
              <button className="btn small" type="button" onClick={() => void loadVersions()} disabled={versionsLoading}>
                ↻ Refresh
              </button>
            </div>
            {versionsLoading && versions.length === 0 && <div className="empty">Loading versions…</div>}
            {!versionsLoading && versions.length === 0 && (
              <div className="empty">No versions found for this site.</div>
            )}
            <div className="list-rows mt">
              {versions.map((version) => {
                const isActive = version.id === activeVersion;
                const previewHref = `${window.location.origin}/sites/${encodeURIComponent(slug)}/versions/${encodeURIComponent(version.id)}/`;
                return (
                  <div className="list-row" key={version.id}>
                    <div>
                      <div className="row">
                        <strong>{version.id}</strong>
                        {isActive && <span className="badge active">Active</span>}
                        {version.source === 'github' && <span className="badge amber">GitHub</span>}
                        {version.note && <span className="muted">{version.note}</span>}
                      </div>
                      <div className="muted">
                        {new Date(version.createdAt).toLocaleString()} · {version.fileCount} files ·{' '}
                        {formatBytes(version.totalBytes)}
                        {version.commitSha ? ` · ${version.commitSha.slice(0, 7)}` : ''}
                      </div>
                    </div>
                    <div className="row">
                      <a className="btn small ghost" href={previewHref} target="_blank" rel="noreferrer">
                        Preview ↗
                      </a>
                      <button
                        className="btn small"
                        type="button"
                        disabled={isActive || versionBusy === version.id}
                        onClick={() => activateVersion(version.id)}
                      >
                        {isActive ? 'Live' : versionBusy === version.id ? 'Working…' : 'Set Live / Rollback'}
                      </button>
                      <button
                        className="btn small danger"
                        type="button"
                        disabled={isActive || versionBusy === version.id}
                        title={
                          isActive
                            ? 'Cannot delete the currently active version. Activate another version first or delete the entire site.'
                            : 'Delete version'
                        }
                        onClick={() => deleteVersion(version.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === 'previews' && (
          <div>
            <div className="row-between">
              <div>
                <h3>Preview Deployments</h3>
                <p className="muted">Branch and pull-request previews under sites/{slug}/previews/.</p>
              </div>
              <button className="btn small" type="button" onClick={() => void loadPreviews()} disabled={previewsLoading}>
                ↻ Refresh
              </button>
            </div>

            <div className="card" style={{ marginTop: 12 }}>
              <h3>Upload Preview</h3>
              <div className="grid-2 mt-sm">
                <div className="field">
                  <label htmlFor="previewId">Preview ID</label>
                  <input
                    id="previewId"
                    type="text"
                    placeholder="pr-12"
                    value={previewIdInput}
                    onChange={(e) => setPreviewIdInput(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="previewBranch">Branch (optional)</label>
                  <input
                    id="previewBranch"
                    type="text"
                    placeholder="feature/login"
                    value={previewBranch}
                    onChange={(e) => setPreviewBranch(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="previewPr">PR Number (optional)</label>
                  <input
                    id="previewPr"
                    type="number"
                    placeholder="12"
                    value={previewPr}
                    onChange={(e) => setPreviewPr(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="previewCommit">Commit SHA (optional)</label>
                  <input
                    id="previewCommit"
                    type="text"
                    placeholder="abc1234"
                    value={previewCommit}
                    onChange={(e) => setPreviewCommit(e.target.value)}
                  />
                </div>
              </div>
              <div className="field mt-sm">
                <label htmlFor="previewFiles">Preview Files</label>
                <input
                  id="previewFiles"
                  type="file"
                  multiple
                  onChange={(e) => setPreviewFiles(Array.from(e.target.files || []))}
                />
              </div>
              <div className="row mt-sm">
                <button className="btn primary" type="button" disabled={previewBusy} onClick={uploadPreview}>
                  {previewBusy ? 'Uploading…' : 'Deploy Preview'}
                </button>
                <span className="muted">{previewFiles.length} file(s) selected</span>
              </div>
            </div>

            {previewsLoading && previews.length === 0 && <div className="empty">Loading previews…</div>}
            {!previewsLoading && previews.length === 0 && (
              <div className="empty">No preview deployments yet.</div>
            )}
            <div className="list-rows mt">
              {previews.map((preview) => {
                const previewHref = `${window.location.origin}/sites/${encodeURIComponent(slug)}/previews/${encodeURIComponent(preview.id)}/`;
                return (
                  <div className="list-row" key={preview.id}>
                    <div>
                      <div className="row">
                        <strong>{preview.id}</strong>
                        {preview.branch && <span className="chip">{preview.branch}</span>}
                        {preview.prNumber !== undefined && <span className="badge amber">PR #{preview.prNumber}</span>}
                      </div>
                      <div className="muted">
                        {new Date(preview.updatedAt || preview.createdAt).toLocaleString()} · {preview.fileCount} files ·{' '}
                        {formatBytes(preview.totalBytes)}
                        {preview.commitSha ? ` · ${preview.commitSha.slice(0, 7)}` : ''}
                      </div>
                    </div>
                    <div className="row">
                      <a className="btn small ghost" href={previewHref} target="_blank" rel="noreferrer">
                        Preview ↗
                      </a>
                      <button
                        className="btn small danger"
                        type="button"
                        disabled={previewBusy}
                        onClick={() => deletePreviewItem(preview.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === 'env' && (
          <EnvVarsTab
            slug={slug}
            config={config}
            github={site.github}
            meta={meta}
            onCountChange={setEnvCount}
            toast={toast}
          />
        )}

        {tab === 'github' && (
          <GitHubTab slug={slug} meta={meta} config={config} updateMeta={updateMeta} toast={toast} />
        )}
      </div>
    </div>
  );
}
