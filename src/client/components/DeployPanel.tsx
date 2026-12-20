import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { StorageConfigPayload } from '../db';

export interface DeployResultView {
  ok: boolean;
  slug: string;
  publicUrl: string;
  fileCount: number;
  totalBytes: number;
  envKeys: string[];
  createdAt: string;
  versionId?: string;
  code?: string;
  suggestedSlug?: string;
  error?: string;
}

interface DeployPanelProps {
  config: StorageConfigPayload | null;
  existingSlug?: string;
  compact?: boolean;
  onDeployed: (result: DeployResultView) => void;
  toast?: (message: string) => void;
}

interface StagedFile {
  file: File;
  path: string;
}

interface EnvRow {
  key: string;
  value: string;
}

function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function traverseEntry(entry: any, prefix: string, out: Array<{ file: File; path: string }>) {
  if (!entry) return;
  if (entry.isFile) {
    const file: File = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
    if (file) out.push({ file, path: prefix ? `${prefix}/${entry.name}` : entry.name });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const readBatch = (): Promise<void> =>
      new Promise((resolve) => {
        reader.readEntries(async (entries: any[]) => {
          if (!entries || entries.length === 0) {
            resolve();
            return;
          }
          for (const child of entries) await traverseEntry(child, nextPrefix, out);
          await readBatch();
          resolve();
        }, () => resolve());
      });
    await readBatch();
  }
}

export function DeployPanel({
  config,
  existingSlug,
  compact,
  onDeployed,
  toast,
}: DeployPanelProps) {
  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [slug, setSlug] = useState('');
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [envPaste, setEnvPaste] = useState('');
  const [dragover, setDragover] = useState(false);
  const [status, setStatus] = useState('');
  const [statusKind, setStatusKind] = useState<'ok' | 'err' | 'info' | ''>('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeployResultView | null>(null);
  const [slugCheck, setSlugCheck] = useState<{
    status: 'idle' | 'checking' | 'done' | 'error';
    available?: boolean;
    suggestedSlug?: string;
    error?: string;
  }>({ status: 'idle' });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  // Live slug availability check for new uploads with a custom slug.
  useEffect(() => {
    if (existingSlug || !config || !slug.trim()) {
      setSlugCheck({ status: 'idle' });
      return undefined;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSlugCheck({ status: 'checking' });
      try {
        const res = await fetch('/api/sites/check-slug', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config, slug: slug.trim() }),
          signal: controller.signal,
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          available?: boolean;
          suggestedSlug?: string;
          error?: string;
        };
        if (controller.signal.aborted) return;
        if (!res.ok || !data.ok) {
          setSlugCheck({
            status: 'error',
            error: data.error || `Slug check failed (HTTP ${res.status})`,
          });
          return;
        }
        setSlugCheck({
          status: 'done',
          available: Boolean(data.available),
          suggestedSlug: data.suggestedSlug,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        setSlugCheck({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [config, existingSlug, slug]);

  function addFiles(list: Array<{ file: File; path: string }>) {
    if (!list.length) return;
    setStaged((prev) => [...prev, ...list]);
  }

  function handleInputFiles(files: FileList | null, useRelativePath: boolean) {
    if (!files) return;
    const items: Array<{ file: File; path: string }> = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      items.push({ file, path: useRelativePath && rel ? rel : file.name });
    }
    addFiles(items);
  }

  async function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragover(false);
    const dt = e.dataTransfer;
    if (!dt) return;
    const items: Array<{ file: File; path: string }> = [];
    const entryItems = dt.items;
    if (entryItems && entryItems.length && typeof (entryItems[0] as any).webkitGetAsEntry === 'function') {
      for (let i = 0; i < entryItems.length; i++) {
        const entry = (entryItems[i] as any).webkitGetAsEntry();
        if (entry) await traverseEntry(entry, '', items);
      }
    } else if (dt.files) {
      for (let i = 0; i < dt.files.length; i++) {
        items.push({ file: dt.files[i], path: dt.files[i].name });
      }
    }
    addFiles(items);
  }

  function importEnvPaste() {
    const rows: EnvRow[] = [];
    for (const line of envPaste.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      rows.push({ key: trimmed.slice(0, eq).trim(), value: trimmed.slice(eq + 1).trim() });
    }
    if (rows.length) {
      setEnvRows((prev) => [...prev, ...rows]);
      setEnvPaste('');
    }
  }

  async function deploy() {
    if (!config) {
      setStatus('Select or save a storage profile first.');
      setStatusKind('err');
      return;
    }
    if (staged.length === 0) {
      setStatus('Add at least one file, folder, or .zip archive.');
      setStatusKind('err');
      return;
    }
    const env: Record<string, string> = {};
    for (const row of envRows) {
      const key = row.key.trim();
      if (key) env[key] = row.value;
    }
    const form = new FormData();
    form.append('config', JSON.stringify(config));
    form.append('mode', existingSlug ? 'update' : 'create');
    const finalSlug = existingSlug || slug.trim();
    if (finalSlug) form.append('slug', finalSlug);
    form.append('env', JSON.stringify(env));
    form.append('paths', JSON.stringify(staged.map((s) => s.path)));
    for (const item of staged) form.append('files', item.file, item.file.name);
    if (existingSlug) form.append('note', 'Quick re-deploy from dashboard');
    setBusy(true);
    setStatus(existingSlug ? 'Uploading new version…' : 'Deploying…');
    setStatusKind('info');
    setResult(null);
    try {
      const res = await fetch('/api/deploy', { method: 'POST', body: form });
      const data = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as DeployResultView;
      if (!res.ok || !data.ok) {
        if (data.code === 'SLUG_CONFLICT' && data.suggestedSlug) {
          setSlugCheck({
            status: 'done',
            available: false,
            suggestedSlug: data.suggestedSlug,
          });
        }
        const message = data.error || `Deploy failed (HTTP ${res.status})`;
        setStatus(message);
        setStatusKind('err');
        return;
      }
      setResult(data);
      setStatus(`Deployed ${data.slug}${data.versionId ? ` · ${data.versionId}` : ''}`);
      setStatusKind('ok');
      setStaged([]);
      if (!existingSlug) setSlug('');
      onDeployed(data);
      toast?.(`Deployed ${data.slug}`);
    } catch (err) {
      setStatus(`Deploy failed: ${err instanceof Error ? err.message : String(err)}`);
      setStatusKind('err');
    } finally {
      setBusy(false);
    }
  }

  const directUrl = result?.publicUrl || '';
  const proxyUrl = result
    ? `${window.location.origin}/sites/${result.slug}/`
    : '';

  return (
    <div>
      <div
        className={`drop-zone${dragover ? ' dragover' : ''}${compact ? ' compact' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragover(true);
        }}
        onDragLeave={() => setDragover(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
      >
        <div className="drop-icon">⇪</div>
        <div className="drop-title">
          {existingSlug ? 'Drop files to publish a new version' : 'Drag & drop your site here'}
        </div>
        <div className="drop-sub">Single .html file, a folder, or a .zip archive</div>
        <div className="drop-actions">
          <button
            className="btn small"
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              fileInputRef.current?.click();
            }}
          >
            Select Files / .zip
          </button>
          <button
            className="btn small"
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              folderInputRef.current?.click();
            }}
          >
            Select Folder
          </button>
        </div>
        <input
          ref={fileInputRef}
          className="hidden-input"
          type="file"
          multiple
          onChange={(e) => {
            handleInputFiles(e.target.files, false);
            e.target.value = '';
          }}
        />
        <input
          ref={folderInputRef}
          className="hidden-input"
          type="file"
          multiple
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={(e) => {
            handleInputFiles(e.target.files, true);
            e.target.value = '';
          }}
        />
      </div>

      <div className="row-between mt-sm">
        <div className="muted">
          {staged.length === 0
            ? 'No files staged yet.'
            : `${staged.length} file${staged.length === 1 ? '' : 's'} staged · ${formatBytes(
                staged.reduce((sum, s) => sum + (s.file.size || 0), 0)
              )}`}
        </div>
        {staged.length > 0 && (
          <button className="btn small ghost" type="button" onClick={() => setStaged([])}>
            Clear files
          </button>
        )}
      </div>

      {staged.length > 0 && (
        <div className="staged-list">
          {staged.slice(0, 120).map((item, idx) => (
            <div className="staged-item" key={`${item.path}-${idx}`}>
              <span className="staged-path">{item.path}</span>
              <span className="staged-size">{formatBytes(item.file.size || 0)}</span>
            </div>
          ))}
        </div>
      )}

      {!existingSlug && (
        <>
          <div className="divider" />
          <div className="field">
            <label htmlFor="slugInput">Custom Slug (optional)</label>
            <input
              id="slugInput"
              type="text"
              placeholder="auto-generated, e.g. swift-maple-4219"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
            {slugCheck.status === 'checking' && (
              <div className="muted">Checking slug availability…</div>
            )}
            {slugCheck.status === 'done' && slugCheck.available && (
              <div className="status ok" style={{ marginTop: 0 }}>
                {slug.trim()} is available
              </div>
            )}
            {slugCheck.status === 'done' && !slugCheck.available && slugCheck.suggestedSlug && (
              <div className="status err" style={{ marginTop: 0 }}>
                Slug taken —{' '}
                <button
                  type="button"
                  className="btn small amber"
                  onClick={() => setSlug(slugCheck.suggestedSlug || '')}
                >
                  Use {slugCheck.suggestedSlug}
                </button>
                <div className="muted" style={{ marginTop: 4 }}>
                  To publish a new version of an existing site, open its Site Details and use
                  Quick Re-Deploy.
                </div>
              </div>
            )}
            {slugCheck.status === 'error' && (
              <div className="muted">{slugCheck.error}</div>
            )}
          </div>
        </>
      )}

      {!compact && (
        <div className="mt">
          <div className="row-between">
            <span className="muted" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: 11 }}>
              Environment Variables
            </span>
            <button
              className="btn small ghost"
              type="button"
              onClick={() => setEnvRows((prev) => [...prev, { key: '', value: '' }])}
            >
              + Add Variable
            </button>
          </div>
          <div className="mt-sm">
            {envRows.map((row, idx) => (
              <div className="env-row" key={idx}>
                <input
                  type="text"
                  placeholder="KEY"
                  aria-label="Environment variable key"
                  value={row.key}
                  onChange={(e) =>
                    setEnvRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r))
                    )
                  }
                />
                <input
                  type="text"
                  placeholder="value"
                  aria-label="Environment variable value"
                  value={row.value}
                  onChange={(e) =>
                    setEnvRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r))
                    )
                  }
                />
                <button
                  className="btn small danger"
                  type="button"
                  onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <details className="mt-sm">
            <summary style={{ cursor: 'pointer', color: 'var(--muted)', fontSize: 12.5 }}>Paste .env</summary>
            <textarea
              className="mt-sm"
              placeholder={'API_URL=https://api.example.com\n# comments are ignored\nDEBUG=true'}
              value={envPaste}
              onChange={(e) => setEnvPaste(e.target.value)}
            />
            <button className="btn small mt-sm" type="button" onClick={importEnvPaste}>
              Import .env
            </button>
          </details>
        </div>
      )}

      {existingSlug && (
        <div className="muted mt">
          Publishing a new version to existing site <code>{existingSlug}</code>.
        </div>
      )}
      <div className="row mt">
        <button className={`btn ${existingSlug ? '' : 'primary'}`} type="button" disabled={busy} onClick={deploy}>
          {busy ? 'Deploying…' : existingSlug ? '↑ Publish New Version' : '🚀 Deploy Site'}
        </button>
      </div>
      {status && <div className={`status ${statusKind}`}>{status}</div>}
      {result && (
        <div className="alert ok mt">
          <strong>Published {result.slug}</strong>
          {result.versionId && <span className="badge active" style={{ marginLeft: 8 }}>{result.versionId}</span>}
          <div style={{ marginTop: 6 }}>
            <a href={proxyUrl} target="_blank" rel="noreferrer">{proxyUrl}</a>
          </div>
          {directUrl && (
            <div className="muted" style={{ marginTop: 4, wordBreak: 'break-all' }}>
              Direct: <a href={directUrl} target="_blank" rel="noreferrer">{directUrl}</a>
            </div>
          )}
          <div className="row mt-sm">
            <button
              className="btn small"
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(proxyUrl);
                toast?.('URL copied');
              }}
            >
              Copy URL
            </button>
            <a className="btn small" href={proxyUrl} target="_blank" rel="noreferrer">
              Open ↗
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
