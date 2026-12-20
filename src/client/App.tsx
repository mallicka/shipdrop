import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  db,
  migrateLegacyProfiles,
  newId,
  profileToConfig,
  type Folder,
  type SiteMeta,
  type StorageProfile,
} from './db';
import { AuthGate } from './components/AuthGate';
import { DeployPanel, type DeployResultView } from './components/DeployPanel';
import { FolderSidebar } from './components/FolderSidebar';
import { ImportFromGitHubSection } from './components/ImportFromGitHubSection';
import { SiteDetailsModal } from './components/SiteDetailsModal';
import { StorageProfileModal } from './components/StorageProfileModal';

interface Site {
  slug: string;
  createdAt: string;
  fileCount: number;
  envKeys: string[];
  totalBytes: number;
  publicUrl: string;
  activeVersion?: string;
  versionCount?: number;
  github?: {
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
  };
}

interface AuthState {
  authRequired: boolean;
  authenticated: boolean;
  configValid: boolean;
  configError?: string;
  details?: string[];
  user?: { email?: string } | null;
}

const FOLDER_COLORS = ['#22d3ee', '#fbbf24', '#a78bfa', '#34d399', '#fb7185', '#60a5fa'];

interface ToastItem {
  id: number;
  text: string;
}

function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function DraggableSiteCard({
  site,
  meta,
  folderName,
  onClick,
}: {
  site: Site;
  meta?: SiteMeta;
  folderName?: string;
  onClick: () => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `site:${site.slug}`,
    data: { slug: site.slug },
  });
  const proxyUrl = `${window.location.origin}/sites/${encodeURIComponent(site.slug)}/`;
  return (
    <article
      ref={setNodeRef}
      className={`site-card${isDragging ? ' dragging' : ''}`}
      onClick={onClick}
      style={{ touchAction: 'none' }}
    >
      <div className="site-card-head">
        <div style={{ minWidth: 0 }}>
          <div className="site-slug">{site.slug}</div>
          <div className="site-meta">
            {site.fileCount} files · {formatBytes(site.totalBytes)}
            {site.activeVersion ? ` · ${site.activeVersion}` : ''}
          </div>
        </div>
        <span
          className="drag-handle"
          title="Drag to a folder"
          aria-label={`Drag ${site.slug}`}
          {...attributes}
          {...listeners}
          onClick={(e) => e.stopPropagation()}
        >
          ⋮⋮
        </span>
      </div>
      <div className="site-url">{proxyUrl}</div>
      {((meta?.githubOwner && meta.githubRepo) || site.github) && (
        <div className="site-meta" style={{ marginTop: 4 }}>
          GitHub:{' '}
          {meta?.githubOwner && meta.githubRepo
            ? `${meta.githubOwner}/${meta.githubRepo}`
            : site.github?.fullName}
        </div>
      )}
      <div className="site-card-footer">
        <div className="row" style={{ gap: 5 }}>
          {folderName ? <span className="chip">{folderName}</span> : <span className="badge muted">Unfiled</span>}
          {site.envKeys.length > 0 && <span className="chip">{site.envKeys.length} env</span>}
        </div>
        <span className="muted">Open details →</span>
      </div>
    </article>
  );
}

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [auth, setAuth] = useState<AuthState>({
    authRequired: false,
    authenticated: false,
    configValid: true,
  });
  const [profiles, setProfiles] = useState<StorageProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<number | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [sitesLoading, setSitesLoading] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [metas, setMetas] = useState<Record<string, SiteMeta>>({});
  const [search, setSearch] = useState('');
  const [activeFolder, setActiveFolder] = useState('all');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [showProfiles, setShowProfiles] = useState(false);
  const [activeDragSlug, setActiveDragSlug] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const addToast = useCallback((text: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2800);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor)
  );

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || null,
    [profiles, activeProfileId]
  );
  const activeConfig = useMemo(
    () => (activeProfile ? profileToConfig(activeProfile) : null),
    [activeProfile]
  );

  const loadWorkspaceData = useCallback(async () => {
    const loadedProfiles = await db.profiles.toArray();
    loadedProfiles.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    setProfiles(loadedProfiles);
    let storedId: number | null = null;
    try {
      const raw = localStorage.getItem('shipdrop:selectedProfile');
      if (raw) storedId = Number(raw);
    } catch {
      storedId = null;
    }
    setActiveProfileId((prev) => {
      if (prev && loadedProfiles.some((p) => p.id === prev)) return prev;
      if (storedId && loadedProfiles.some((p) => p.id === storedId)) return storedId;
      return loadedProfiles.length ? loadedProfiles[0].id ?? null : null;
    });
    const loadedFolders = await db.folders.toArray();
    setFolders(loadedFolders);
    const loadedMeta = await db.siteMeta.toArray();
    const metaMap: Record<string, SiteMeta> = {};
    for (const m of loadedMeta) metaMap[m.slug] = m;
    setMetas(metaMap);
  }, []);

  const loadAuth = useCallback(async () => {
    setAuthLoading(true);
    try {
      const res = await fetch('/api/auth/status', { headers: { accept: 'application/json' } });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        authRequired?: boolean;
        authenticated?: boolean;
        configValid?: boolean;
        configError?: string;
        details?: string[];
        user?: { email?: string };
        error?: string;
      };
      setAuth({
        authRequired: Boolean(data.authRequired),
        authenticated: Boolean(data.authenticated),
        configValid: data.configValid !== false && data.ok !== false,
        configError: data.configError || (data.ok === false ? data.error : undefined),
        details: data.details,
        user: data.user || null,
      });
      if (data.ok !== false && data.configValid !== false) {
        await migrateLegacyProfiles();
        await loadWorkspaceData();
      }
    } catch (err) {
      setAuth({
        authRequired: false,
        authenticated: false,
        configValid: true,
        configError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAuthLoading(false);
    }
  }, [loadWorkspaceData]);

  useEffect(() => {
    void loadAuth();
  }, [loadAuth]);

  // When auth gate passes after a sign-in, refresh workspace data.
  useEffect(() => {
    if (auth.configValid && (!auth.authRequired || auth.authenticated)) {
      void loadWorkspaceData();
    }
  }, [auth.authRequired, auth.authenticated, auth.configValid, loadWorkspaceData]);

  useEffect(() => {
    if (activeProfileId === null) {
      setSites([]);
      return;
    }
    try {
      localStorage.setItem('shipdrop:selectedProfile', String(activeProfileId));
    } catch {
      // Ignore storage failures.
    }
  }, [activeProfileId]);

  const loadSitesForProfile = useCallback(async (profile: StorageProfile) => {
    setSitesLoading(true);
    try {
      const res = await fetch('/api/sites', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: profileToConfig(profile) }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sites?: Site[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        addToast(data.error || `Could not load sites (HTTP ${res.status})`);
        setSites([]);
        return;
      }
      setSites(Array.isArray(data.sites) ? data.sites : []);
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err));
      setSites([]);
    } finally {
      setSitesLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    const profile = profiles.find((p) => p.id === activeProfileId);
    if (profile && auth.configValid && (!auth.authRequired || auth.authenticated)) {
      void loadSitesForProfile(profile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProfileId, profiles, auth.authRequired, auth.authenticated, auth.configValid]);

  const refreshProfiles = useCallback(async () => {
    const loaded = await db.profiles.toArray();
    loaded.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    setProfiles(loaded);
  }, []);

  const updateMeta = useCallback(async (slug: string, patch: Partial<SiteMeta>) => {
    const existing = await db.siteMeta.get(slug);
    const next: SiteMeta = {
      ...(existing || { slug, updatedAt: '' }),
      ...patch,
      slug,
      updatedAt: new Date().toISOString(),
    };
    await db.siteMeta.put(next);
    setMetas((prev) => ({ ...prev, [slug]: next }));
  }, []);

  async function createFolder(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const existing = await db.folders.toArray();
    const folder: Folder = {
      id: newId('folder'),
      name: trimmed,
      color: FOLDER_COLORS[existing.length % FOLDER_COLORS.length],
      order: existing.reduce((max, f) => Math.max(max, f.order), 0) + 1,
      createdAt: new Date().toISOString(),
    };
    await db.folders.put(folder);
    setFolders((prev) => [...prev, folder]);
    addToast(`Folder "${trimmed}" created`);
  }

  async function renameFolder(id: string, name: string) {
    const folder = folders.find((f) => f.id === id);
    if (!folder) return;
    const next = { ...folder, name };
    await db.folders.put(next);
    setFolders((prev) => prev.map((f) => (f.id === id ? next : f)));
    addToast('Folder renamed');
  }

  async function deleteFolder(id: string) {
    await db.folders.delete(id);
    const affected = await db.siteMeta.where('folderId').equals(id).toArray();
    const now = new Date().toISOString();
    for (const meta of affected) {
      await db.siteMeta.put({ ...meta, folderId: null, updatedAt: now });
    }
    setFolders((prev) => prev.filter((f) => f.id !== id));
    setMetas((prev) => {
      const next = { ...prev };
      for (const slug of Object.keys(next)) {
        if (next[slug].folderId === id) next[slug] = { ...next[slug], folderId: null };
      }
      return next;
    });
    if (activeFolder === id) setActiveFolder('all');
    addToast('Folder deleted');
  }

  async function handleDragEnd(event: DragEndEvent) {
    setActiveDragSlug(null);
    const activeId = String(event.active.id || '');
    const overId = event.over ? String(event.over.id) : '';
    if (!activeId.startsWith('site:') || !overId.startsWith('folder:')) return;
    const slug = activeId.slice('site:'.length);
    const target = overId.slice('folder:'.length);
    if (target === 'all') return;
    const folderId = target === 'unfiled' ? null : target;
    const current = metas[slug]?.folderId ?? null;
    if (current === folderId) return;
    await updateMeta(slug, { folderId });
    const folderName = folderId ? folders.find((f) => f.id === folderId)?.name || 'folder' : 'Unfiled';
    addToast(`Moved ${slug} to ${folderName}`);
  }

  function handleDragStart(event: DragStartEvent) {
    const activeId = String(event.active.id || '');
    if (activeId.startsWith('site:')) setActiveDragSlug(activeId.slice('site:'.length));
  }

  function onDeployed(result: DeployResultView) {
    void loadSitesForProfile(activeProfile || ({} as StorageProfile));
  }

  function handleRenamed(oldSlug: string, newSlug: string) {
    setMetas((prev) => {
      const next = { ...prev };
      const oldMeta = next[oldSlug];
      delete next[oldSlug];
      if (oldMeta) next[newSlug] = { ...oldMeta, slug: newSlug, updatedAt: new Date().toISOString() };
      return next;
    });
    void (async () => {
      const oldMeta = await db.siteMeta.get(oldSlug);
      if (oldMeta) {
        await db.siteMeta.delete(oldSlug);
        await db.siteMeta.put({ ...oldMeta, slug: newSlug, updatedAt: new Date().toISOString() });
      }
    })();
    setSelectedSlug(newSlug);
    if (activeProfile) void loadSitesForProfile(activeProfile);
  }

  function handleDeleted(slug: string) {
    setSelectedSlug(null);
    setMetas((prev) => {
      const next = { ...prev };
      delete next[slug];
      return next;
    });
    void db.siteMeta.delete(slug);
    if (activeProfile) void loadSitesForProfile(activeProfile);
  }

  const folderNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const f of folders) map[f.id] = f.name;
    return map;
  }, [folders]);

  const folderCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const site of sites) {
      const folderId = metas[site.slug]?.folderId;
      if (folderId) counts[folderId] = (counts[folderId] || 0) + 1;
    }
    return counts;
  }, [sites, metas]);

  const unfiledCount = useMemo(
    () => sites.filter((site) => !metas[site.slug]?.folderId).length,
    [sites, metas]
  );

  const filteredSites = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sites.filter((site) => {
      const meta = metas[site.slug];
      if (activeFolder === 'unfiled' && meta?.folderId) return false;
      if (activeFolder !== 'all' && activeFolder !== 'unfiled' && meta?.folderId !== activeFolder) {
        return false;
      }
      if (!q) return true;
      const folderName = meta?.folderId ? folderNameById[meta.folderId] || '' : '';
      const repo = meta ? `${meta.githubOwner || ''}/${meta.githubRepo || ''}` : '';
      return (
        site.slug.toLowerCase().includes(q) ||
        folderName.toLowerCase().includes(q) ||
        repo.toLowerCase().includes(q)
      );
    });
  }, [sites, metas, search, activeFolder, folderNameById]);

  const selectedSite = selectedSlug ? sites.find((s) => s.slug === selectedSlug) || null : null;
  const selectedMeta: SiteMeta = selectedSlug
    ? metas[selectedSlug] || { slug: selectedSlug, updatedAt: '' }
    : { slug: '', updatedAt: '' };
  const draggedSite = activeDragSlug ? sites.find((s) => s.slug === activeDragSlug) : null;

  if (authLoading) {
    return (
      <div className="wrap">
        <div className="empty">Loading ShipDrop…</div>
      </div>
    );
  }

  const signedIn = !auth.authRequired || auth.authenticated;

  return (
    <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-mark">↑</div>
          <div>
            <h1 className="brand-title">
              Ship<span>Drop</span>
            </h1>
            <p className="brand-sub">
              Publish static sites straight to your own S3, R2, or MinIO bucket. Credentials stay in your browser.
            </p>
          </div>
          <div className="topbar-actions">
            {auth.authRequired && auth.authenticated && auth.user?.email && (
              <>
                <span className="user-chip" title="Signed-in user">
                  {auth.user.email}
                </span>
                <button
                  className="btn small ghost"
                  type="button"
                  onClick={async () => {
                    await fetch('/api/auth/sign-out', { method: 'POST' });
                    void loadAuth();
                  }}
                >
                  Sign Out
                </button>
              </>
            )}
            {signedIn && auth.configValid && (
              <>
                <button className="btn small" type="button" onClick={() => setShowProfiles(true)}>
                  Storage Profiles
                </button>
                {activeProfile && (
                  <button
                    className="btn small ghost"
                    type="button"
                    disabled={sitesLoading}
                    onClick={() => void loadSitesForProfile(activeProfile)}
                  >
                    ↻ Refresh
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </header>

      <main className="wrap">
        {!auth.configValid && (
          <section className="alert err" role="alert">
            <strong>Configuration error</strong>
            <div>{auth.configError || 'The server reported a configuration problem.'}</div>
            {auth.details && auth.details.length > 0 && (
              <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                {auth.details.map((detail, i) => (
                  <li key={i}>{detail}</li>
                ))}
              </ul>
            )}
          </section>
        )}

        {auth.configValid && auth.authRequired && !auth.authenticated && (
          <AuthGate onAuthenticated={() => void loadAuth()} />
        )}

        {auth.configValid && signedIn && (
          <div className="grid-main">
            <div>
              <section className="card">
                <div className="card-head">
                  <div>
                    <h2>Publish a Site</h2>
                    <p className="hint">
                      Drop a single HTML file, a folder, or a .zip archive. Folders and zips are normalized automatically.
                    </p>
                  </div>
                  {!activeProfile && (
                    <button className="btn small primary" type="button" onClick={() => setShowProfiles(true)}>
                      + Add Storage Profile
                    </button>
                  )}
                </div>
                {!activeProfile && (
                  <div className="alert warn" style={{ marginBottom: 12 }}>
                    No storage profile selected. Open <strong>Storage Profiles</strong> and use the{' '}
                    <strong>⚡ Local MinIO Preset</strong> or enter your S3 / R2 details.
                  </div>
                )}
                <DeployPanel
                  config={activeConfig}
                  onDeployed={onDeployed}
                  toast={addToast}
                />
              </section>

              <ImportFromGitHubSection
                config={activeConfig}
                sites={sites}
                metas={metas}
                onImported={() => {
                  if (activeProfile) void loadSitesForProfile(activeProfile);
                }}
                onOpenSiteDetails={(slug) => setSelectedSlug(slug)}
                updateMeta={updateMeta}
                toast={addToast}
              />

              <section className="card">
                <div className="card-head">
                  <div>
                    <h2>Deployed Sites</h2>
                    <p className="hint">
                      {activeProfile
                        ? `Bucket "${activeProfile.bucket}" · ${sites.length} site${sites.length === 1 ? '' : 's'}`
                        : 'Select a storage profile to load deployed sites.'}
                    </p>
                  </div>
                  <button
                    className="btn small"
                    type="button"
                    disabled={!activeProfile || sitesLoading}
                    onClick={() => activeProfile && void loadSitesForProfile(activeProfile)}
                  >
                    {sitesLoading ? 'Loading…' : '↻ Refresh'}
                  </button>
                </div>

                <div className="field">
                  <label htmlFor="siteSearch">Search Sites</label>
                  <input
                    id="siteSearch"
                    type="text"
                    placeholder="Search by slug, folder, or GitHub repo…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>

                {!activeProfile && (
                  <div className="empty">Select a storage profile to load deployed sites.</div>
                )}
                {activeProfile && !sitesLoading && sites.length === 0 && (
                  <div className="empty">No deployed sites yet. Publish your first site above.</div>
                )}
                {activeProfile && sites.length > 0 && filteredSites.length === 0 && (
                  <div className="empty">No sites match your search or folder filter.</div>
                )}
                {filteredSites.length > 0 && (
                  <div className="site-grid">
                    {filteredSites.map((site) => {
                      const meta = metas[site.slug];
                      const folderName = meta?.folderId ? folderNameById[meta.folderId] : undefined;
                      return (
                        <DraggableSiteCard
                          key={site.slug}
                          site={site}
                          meta={meta}
                          folderName={folderName}
                          onClick={() => setSelectedSlug(site.slug)}
                        />
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            <FolderSidebar
              folders={folders}
              totalSites={sites.length}
              unfiledCount={unfiledCount}
              folderCounts={folderCounts}
              activeFolder={activeFolder}
              onSelect={setActiveFolder}
              onCreate={(name) => void createFolder(name)}
              onRename={(id, name) => void renameFolder(id, name)}
              onDelete={(id) => void deleteFolder(id)}
            />
          </div>
        )}
      </main>

      <StorageProfileModal
        open={showProfiles}
        profiles={profiles}
        activeId={activeProfileId}
        onClose={() => setShowProfiles(false)}
        onSelect={(id) => setActiveProfileId(id)}
        onChanged={refreshProfiles}
        toast={addToast}
      />

      {selectedSite && (
        <SiteDetailsModal
          key={selectedSite.slug}
          site={selectedSite}
          meta={selectedMeta}
          config={activeConfig}
          folders={folders}
          onClose={() => setSelectedSlug(null)}
          onRenamed={handleRenamed}
          onDeleted={handleDeleted}
          onChanged={() => {
            if (activeProfile) void loadSitesForProfile(activeProfile);
          }}
          updateMeta={updateMeta}
          toast={addToast}
        />
      )}

      <DragOverlay>
        {draggedSite ? (
          <div className="drag-overlay-card">
            <div className="site-slug">{draggedSite.slug}</div>
            <div className="muted">Drop onto a folder</div>
          </div>
        ) : null}
      </DragOverlay>

      <div className="toasts" aria-live="polite">
        {toasts.map((toast) => (
          <div className="toast" key={toast.id}>
            {toast.text}
          </div>
        ))}
      </div>
    </DndContext>
  );
}
