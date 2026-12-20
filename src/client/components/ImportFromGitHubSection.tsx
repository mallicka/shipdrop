import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { SiteMeta, StorageConfigPayload } from '../db';
import { SecretsSyncBanner, type SecretsResult } from './SecretsSyncBanner';
import { WorkflowFallbackCard } from './WorkflowFallbackCard';

interface GitHubSiteLink {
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

export interface SiteWithGithub {
  slug: string;
  createdAt: string;
  fileCount: number;
  envKeys: string[];
  totalBytes: number;
  publicUrl: string;
  activeVersion?: string;
  versionCount?: number;
  github?: GitHubSiteLink;
}

interface RepoSummary {
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
  updatedAt: string;
  htmlUrl: string;
  language: string | null;
  description: string | null;
}

interface GithubStatus {
  ok?: boolean;
  configured: boolean;
  connected: boolean;
  user?: { login: string; name: string; avatarUrl: string };
}

interface ConnectionTest {
  ok: boolean;
  connected: boolean;
  user?: { login: string; name: string; avatarUrl: string };
  scopes?: string[];
  rateLimit?: { remaining: number | null; limit: number | null };
  latencyMs: number;
  repoAccessOk: boolean;
  message: string;
  error?: string;
}

interface Detection {
  framework: string;
  label: string;
  packageManager: string;
  installCommand: string;
  buildCommand: string;
  outputDir: string;
  notes: string[] | string;
}

interface ImportResult {
  ok: boolean;
  slug: string;
  publicUrl: string;
  workflowPath: string;
  workflowUrl?: string;
  dispatched: boolean;
  dispatchWarning?: string;
  workflowCommitted?: boolean;
  needsManualWorkflow?: boolean;
  workflowReason?: string;
  workflowYaml?: string;
  oneClickAddUrl?: string;
  branch?: string;
  owner?: string;
  repo?: string;
  github?: GitHubSiteLink;
  secretsResult?: SecretsResult;
  code?: string;
  error?: string;
  existingSlug?: string;
  suggestedSlug?: string;
}

interface ManualFallbackState {
  owner: string;
  repo: string;
  branch: string;
  workflowYaml: string;
  oneClickAddUrl?: string;
  reason?: string;
}

interface SlugCheckState {
  status: 'idle' | 'checking' | 'done' | 'error';
  available?: boolean;
  slug?: string;
  suggestedSlug?: string;
  error?: string;
}

interface ImportFromGitHubSectionProps {
  config: StorageConfigPayload | null;
  sites: SiteWithGithub[];
  metas: Record<string, SiteMeta>;
  onImported: () => void;
  onOpenSiteDetails: (slug: string) => void;
  updateMeta: (slug: string, patch: Partial<SiteMeta>) => Promise<void>;
  toast: (message: string) => void;
}

function sanitizeSlugInput(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '');
}

function formatUpdated(iso: string): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const days = Math.floor((Date.now() - time) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days}d ago`;
  return new Date(time).toLocaleDateString();
}

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  return data;
}

function GitHubIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="h-5 w-5 fill-current text-slate-100"
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 fill-slate-500"
    >
      <path
        fillRule="evenodd"
        d="M9 3.5a5.5 5.5 0 1 0 3.4 9.83l3.14 3.13a.75.75 0 1 0 1.06-1.06l-3.13-3.14A5.5 5.5 0 0 0 9 3.5Zm-4 5.5a4 4 0 1 1 8 0 4 4 0 0 1-8 0Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className={`h-4 w-4 shrink-0 fill-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
    >
      <path
        fillRule="evenodd"
        d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.06l3.71-3.83a.75.75 0 1 1 1.08 1.04l-4.25 4.39a.75.75 0 0 1-1.08 0L5.21 8.27a.75.75 0 0 1 .02-1.06Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

export function ImportFromGitHubSection({
  config,
  sites,
  metas,
  onImported,
  onOpenSiteDetails,
  updateMeta,
  toast,
}: ImportFromGitHubSectionProps) {
  const [status, setStatus] = useState<GithubStatus>({
    configured: false,
    connected: false,
  });
  const [statusLoading, setStatusLoading] = useState(true);
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTest | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedFullName, setSelectedFullName] = useState('');

  const [branch, setBranch] = useState('main');
  const [slug, setSlug] = useState('');
  const [framework, setFramework] = useState('');
  const [frameworkLabel, setFrameworkLabel] = useState('');
  const [detectionNotes, setDetectionNotes] = useState<string[]>([]);
  const [detectError, setDetectError] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [installCommand, setInstallCommand] = useState('');
  const [buildCommand, setBuildCommand] = useState('');
  const [outputDir, setOutputDir] = useState('.');
  const [enablePreviews, setEnablePreviews] = useState(true);
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [serverExistingSlug, setServerExistingSlug] = useState('');
  const [slugCheck, setSlugCheck] = useState<SlugCheckState>({ status: 'idle' });
  const [importing, setImporting] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [error, setError] = useState('');
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [manualFallback, setManualFallback] = useState<ManualFallbackState | null>(null);
  const [fallbackSecrets, setFallbackSecrets] = useState<SecretsResult | null>(null);

  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const listboxId = `${baseId}-listbox`;
  const searchId = `${baseId}-search`;
  const hintId = `${baseId}-hint`;
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const loadRepos = useCallback(async () => {
    setReposLoading(true);
    setReposError('');
    try {
      const res = await fetch('/api/github/repos', {
        headers: { accept: 'application/json' },
      });
      const data = await readJson<RepoSummary[] | { repos?: RepoSummary[] }>(res);
      setRepos(Array.isArray(data) ? data : Array.isArray(data.repos) ? data.repos : []);
    } catch (err) {
      setReposError(err instanceof Error ? err.message : String(err));
      setRepos([]);
    } finally {
      setReposLoading(false);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await fetch('/api/github/status', {
        headers: { accept: 'application/json' },
      });
      const data = await readJson<GithubStatus>(res);
      setStatus(data);
      if (data.configured && data.connected) {
        await loadRepos();
      } else {
        setRepos([]);
      }
    } catch (err) {
      setReposError(err instanceof Error ? err.message : String(err));
    } finally {
      setStatusLoading(false);
    }
  }, [loadRepos]);

  useEffect(() => {
    void loadStatus();
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('github') === 'connected') {
        url.searchParams.delete('github');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // URL cleanup is best-effort.
    }
  }, [loadStatus]);

  // Close the picker on outside clicks.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  // Focus the search field when the picker opens.
  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => searchRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [open]);

  const importedByRepo = useMemo(() => {
    const map = new Map<string, string>();
    for (const meta of Object.values(metas)) {
      if (meta.githubOwner && meta.githubRepo) {
        map.set(`${meta.githubOwner}/${meta.githubRepo}`.toLowerCase(), meta.slug);
      }
    }
    for (const site of sites) {
      const fullName = site.github?.fullName;
      if (fullName) map.set(fullName.toLowerCase(), site.slug);
    }
    return map;
  }, [metas, sites]);

  const filteredRepos = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter((repo) => {
      const haystack = [
        repo.fullName,
        repo.owner,
        repo.name,
        repo.language || '',
        repo.description || '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [repos, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  const selectedRepo = useMemo(
    () => repos.find((repo) => repo.fullName === selectedFullName) || null,
    [repos, selectedFullName]
  );

  const existingImportedSlug = useMemo(() => {
    if (!selectedRepo) return '';
    return (
      importedByRepo.get(selectedRepo.fullName.toLowerCase()) || serverExistingSlug || ''
    );
  }, [selectedRepo, importedByRepo, serverExistingSlug]);

  const canImport = Boolean(selectedRepo) && Boolean(config);

  // Live debounced slug availability check.
  useEffect(() => {
    if (!config || !selectedRepo || !slug.trim()) {
      setSlugCheck({ status: 'idle' });
      return undefined;
    }
    if (existingImportedSlug && !allowDuplicate) {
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
          slug?: string;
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
          slug: data.slug,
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
  }, [config, selectedRepo, slug, existingImportedSlug, allowDuplicate]);

  async function detectRepo(repo: RepoSummary) {
    setDetecting(true);
    setDetectError('');
    setFramework('');
    setFrameworkLabel('');
    setDetectionNotes([]);
    try {
      const branchParam = repo.defaultBranch || 'main';
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/detect?branch=${encodeURIComponent(branchParam)}`,
        { headers: { accept: 'application/json' } }
      );
      const data = await readJson<Detection>(res);
      setFramework(data.framework || '');
      setFrameworkLabel(data.label || '');
      setInstallCommand(data.installCommand || '');
      setBuildCommand(data.buildCommand || '');
      setOutputDir(data.outputDir || '.');
      const notes = Array.isArray(data.notes)
        ? data.notes
        : data.notes
          ? [String(data.notes)]
          : [];
      setDetectionNotes(notes);
    } catch (err) {
      setDetectError(
        `Could not auto-detect build settings: ${err instanceof Error ? err.message : String(err)}. You can fill them in manually.`
      );
    } finally {
      setDetecting(false);
    }
  }

  function selectRepo(repo: RepoSummary) {
    setSelectedFullName(repo.fullName);
    setOpen(false);
    setQuery('');
    setAllowDuplicate(false);
    setServerExistingSlug('');
    setError('');
    setImportResult(null);
    setManualFallback(null);
    setFallbackSecrets(null);
    setDetectError('');
    setSlugCheck({ status: 'idle' });
    setBranch(repo.defaultBranch || 'main');
    setSlug(sanitizeSlugInput(repo.name) || 'my-site');
    setEnablePreviews(true);
    void detectRepo(repo);
  }

  async function testConnection() {
    setTesting(true);
    setError('');
    try {
      const res = await fetch('/api/github/test', {
        method: 'GET',
        headers: { accept: 'application/json' },
      });
      const data = (await res.json().catch(() => ({}))) as ConnectionTest;
      setTestResult(data);
      if (res.status === 401) {
        setStatus((prev) => ({ ...prev, connected: false, user: undefined }));
      }
    } catch (err) {
      setTestResult({
        ok: false,
        connected: status.connected,
        latencyMs: 0,
        repoAccessOk: false,
        message: 'Connection test failed.',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }

  async function disconnect() {
    setDisconnecting(true);
    try {
      await fetch('/api/github/logout', { method: 'POST' });
      setStatus((prev) => ({ ...prev, connected: false, user: undefined }));
      setRepos([]);
      setSelectedFullName('');
      setOpen(false);
      setTestResult(null);
      setImportResult(null);
      setFallbackSecrets(null);
      toast('GitHub disconnected');
    } finally {
      setDisconnecting(false);
    }
  }

  async function deployExisting() {
    if (!selectedRepo) return;
    setDispatching(true);
    setError('');
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/dispatch`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ branch: branch.trim() || selectedRepo.defaultBranch || 'main' }),
        }
      );
      const data = await readJson<{ ref: string }>(res);
      toast(`Deploy started on ${data.ref}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDispatching(false);
    }
  }

  async function importAndDeploy() {
    if (!config || !selectedRepo) return;
    const trimmedSlug = slug.trim();
    if (!trimmedSlug) {
      setError('Enter a slug for the site.');
      return;
    }
    setImporting(true);
    setError('');
    setImportResult(null);
    setManualFallback(null);
    setFallbackSecrets(null);
    setServerExistingSlug('');
    try {
      const res = await fetch('/api/github/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          config,
          owner: selectedRepo.owner,
          repo: selectedRepo.name,
          slug: trimmedSlug,
          branch: branch.trim() || selectedRepo.defaultBranch || 'main',
          installCommand,
          buildCommand,
          outputDir: outputDir.trim() || '.',
          enablePreviews,
          autoResolveSlug: false,
          triggerDispatch: true,
          allowDuplicateRepo: allowDuplicate,
          ...(framework ? { framework } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as ImportResult;
      if (!res.ok || !data.ok) {
        if (data.code === 'REPO_ALREADY_IMPORTED' && data.existingSlug) {
          setServerExistingSlug(data.existingSlug);
          setError(
            data.error ||
              `This repository is already imported as "${data.existingSlug}".`
          );
        } else if (data.code === 'SLUG_CONFLICT' && data.suggestedSlug) {
          setSlugCheck({
            status: 'done',
            available: false,
            slug: trimmedSlug,
            suggestedSlug: data.suggestedSlug,
          });
          setError(
            `Slug "${trimmedSlug}" is already taken. Use "${data.suggestedSlug}" or choose another slug.`
          );
        } else {
          const message = data.error || `Import failed (HTTP ${res.status})`;
          if (
            data.needsManualWorkflow ||
            /resource not accessible by integration/i.test(message)
          ) {
            const fallbackBranch =
              branch.trim() || selectedRepo.defaultBranch || 'main';
            let workflowYaml = data.workflowYaml || '';
            if (!workflowYaml) {
              try {
                const previewRes = await fetch('/api/github/workflow/preview', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    slug: trimmedSlug,
                    branch: fallbackBranch,
                    installCommand,
                    buildCommand,
                    outputDir: outputDir.trim() || '.',
                    enablePreviews,
                    shipdropUrl: window.location.origin,
                  }),
                });
                const preview = (await previewRes.json().catch(() => ({}))) as {
                  yaml?: string;
                };
                workflowYaml = preview.yaml || '';
              } catch {
                workflowYaml = '';
              }
            }
            setManualFallback({
              owner: data.owner || selectedRepo.owner,
              repo: data.repo || selectedRepo.name,
              branch: data.branch || fallbackBranch,
              workflowYaml,
              oneClickAddUrl: data.oneClickAddUrl,
              reason: data.workflowReason || message,
            });
            setFallbackSecrets(data.secretsResult ?? null);
            setError(message);
          } else {
            setError(message);
          }
        }
        return;
      }

      await updateMeta(data.slug, {
        githubOwner: selectedRepo.owner,
        githubRepo: selectedRepo.name,
        branch: data.github?.branch || branch.trim() || selectedRepo.defaultBranch || 'main',
        framework: framework || undefined,
        installCommand,
        buildCommand,
        outputDir: outputDir.trim() || '.',
        enablePreviews,
      });
      setImportResult(data);
      setServerExistingSlug('');
      toast(`Imported ${data.slug}`);
      onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  function handleComboboxKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      document.getElementById(triggerId)?.focus();
      return;
    }
    if (!open) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) =>
        filteredRepos.length === 0 ? 0 : (prev + 1) % filteredRepos.length
      );
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) =>
        filteredRepos.length === 0
          ? 0
          : (prev - 1 + filteredRepos.length) % filteredRepos.length
      );
    } else if (event.key === 'Enter') {
      const repo = filteredRepos[activeIndex];
      if (repo) {
        event.preventDefault();
        selectRepo(repo);
      }
    }
  }

  const showImportForm = Boolean(selectedRepo) && (!existingImportedSlug || allowDuplicate);
  const proxyUrl = importResult
    ? `${typeof window !== 'undefined' ? window.location.origin : ''}/sites/${encodeURIComponent(importResult.slug)}/`
    : '';

  return (
    <section className="mb-5 rounded-2xl border border-slate-800 bg-linear-to-b from-slate-900 to-slate-950 p-5 shadow-xl shadow-black/25">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-700 bg-slate-800/80">
              <GitHubIcon />
            </span>
            <div>
              <h2 className="text-base font-semibold tracking-tight text-slate-100">
                Import from GitHub
              </h2>
              <p className="text-xs text-slate-400">
                Pick a repository to deploy. ShipDrop commits the workflow and reserves the slug.
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {status.connected && status.user ? (
              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
                {status.user.avatarUrl ? (
                  <img
                    src={status.user.avatarUrl}
                    alt=""
                    width={20}
                    height={20}
                    className="h-5 w-5 rounded-full"
                  />
                ) : null}
                Connected as @{status.user.login}
              </span>
            ) : statusLoading ? (
              <span className="inline-flex items-center rounded-full border border-slate-700 bg-slate-800/70 px-3 py-1 text-xs font-medium text-slate-400">
                Checking GitHub…
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full border border-slate-700 bg-slate-800/70 px-3 py-1 text-xs font-medium text-slate-300">
                Not connected
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!statusLoading && !status.connected && status.configured && (
            <a
              href="/api/github/login"
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-emerald-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            >
              <GitHubIcon />
              Connect GitHub
            </a>
          )}
          {status.connected && (
            <>
              <button
                type="button"
                onClick={() => void testConnection()}
                disabled={testing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-slate-600 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {testing ? 'Testing…' : 'Test Connection'}
              </button>
              <button
                type="button"
                onClick={() => void disconnect()}
                disabled={disconnecting}
                className="inline-flex items-center rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {disconnecting ? 'Disconnecting…' : 'Disconnect'}
              </button>
            </>
          )}
        </div>
      </div>

      {!statusLoading && !status.configured && (
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          GitHub OAuth is not configured on this server. Set{' '}
          <code className="rounded bg-amber-500/15 px-1 py-0.5">GITHUB_CLIENT_ID</code> and{' '}
          <code className="rounded bg-amber-500/15 px-1 py-0.5">GITHUB_CLIENT_SECRET</code> to
          connect an account.
        </div>
      )}

      {testResult && (
        <div
          role="status"
          className={`mt-4 rounded-xl border px-3 py-2 text-xs ${
            testResult.ok
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
          }`}
        >
          {testResult.ok ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">Connection OK</span>
              <span>{testResult.latencyMs} ms</span>
              <span>
                Rate limit{' '}
                {testResult.rateLimit?.remaining ?? '—'} /{' '}
                {testResult.rateLimit?.limit ?? '—'}
              </span>
              <span>
                Repository access {testResult.repoAccessOk ? 'OK' : 'failed'}
              </span>
              {testResult.scopes && testResult.scopes.length > 0 && (
                <span className="text-emerald-300/80">
                  Scopes: {testResult.scopes.join(', ')}
                </span>
              )}
            </div>
          ) : (
            <div>
              <div className="font-semibold">Connection failed</div>
              <div className="mt-0.5">{testResult.error || testResult.message}</div>
              {testResult.latencyMs > 0 && (
                <div className="mt-0.5 text-rose-300/80">{testResult.latencyMs} ms</div>
              )}
            </div>
          )}
        </div>
      )}

      {status.connected && (
        <div className="mt-4">
          {!config && (
            <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              Select or add a storage profile before importing a repository.
            </div>
          )}

          <label
            htmlFor={triggerId}
            className="mb-1.5 block text-xs font-medium text-slate-400"
          >
            Repository
          </label>
          <div ref={rootRef} className="relative">
            <button
              id={triggerId}
              type="button"
              aria-haspopup="listbox"
              aria-expanded={open}
              aria-controls={open ? listboxId : undefined}
              aria-describedby={hintId}
              disabled={reposLoading}
              onClick={() => setOpen((prev) => !prev)}
              onKeyDown={handleComboboxKeyDown}
              className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-left text-sm text-slate-100 transition hover:border-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/30 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {selectedRepo ? (
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{selectedRepo.fullName}</span>
                  <span
                    className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
                      selectedRepo.private
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        : 'border-slate-600 bg-slate-800 text-slate-300'
                    }`}
                  >
                    {selectedRepo.private ? 'Private' : 'Public'}
                  </span>
                </span>
              ) : (
                <span className="text-slate-400">
                  {reposLoading ? 'Loading repositories…' : 'Select a repository'}
                </span>
              )}
              <ChevronIcon open={open} />
            </button>
            <span id={hintId} className="sr-only">
              Search and choose a GitHub repository to import.
            </span>

            {open && (
              <div className="absolute left-0 right-0 z-30 mt-2 rounded-xl border border-slate-700 bg-slate-900 p-2 shadow-2xl shadow-black/50">
                <div className="relative">
                  <SearchIcon />
                  <input
                    ref={searchRef}
                    id={searchId}
                    type="text"
                    role="combobox"
                    aria-label="Search repositories"
                    aria-expanded={open}
                    aria-controls={listboxId}
                    aria-activedescendant={
                      filteredRepos[activeIndex]
                        ? `${baseId}-option-${activeIndex}`
                        : undefined
                    }
                    aria-autocomplete="list"
                    placeholder="Search by name, owner, language, or description"
                    autoComplete="off"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={handleComboboxKeyDown}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/80 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/30"
                  />
                </div>

                {reposError && (
                  <div className="mt-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                    {reposError}
                  </div>
                )}

                <ul
                  id={listboxId}
                  role="listbox"
                  aria-label="Repositories"
                  className="mt-2 max-h-80 overflow-auto"
                  onKeyDown={handleComboboxKeyDown}
                >
                  {!reposLoading && filteredRepos.length === 0 && !reposError && (
                    <li className="px-3 py-4 text-center text-xs text-slate-400">
                      {query.trim()
                        ? `No repositories match "${query.trim()}".`
                        : 'No repositories found for this account.'}
                    </li>
                  )}
                  {filteredRepos.map((repo, index) => {
                    const importedSlug = importedByRepo.get(repo.fullName.toLowerCase());
                    const isActive = index === activeIndex;
                    const isSelected = repo.fullName === selectedFullName;
                    return (
                      <li
                        key={repo.fullName}
                        id={`${baseId}-option-${index}`}
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => selectRepo(repo)}
                        className={`cursor-pointer rounded-lg px-3 py-2.5 transition ${
                          isActive
                            ? 'bg-slate-800 ring-1 ring-inset ring-cyan-400/40'
                            : 'hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-slate-100">
                                {repo.fullName}
                              </span>
                              <span
                                className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
                                  repo.private
                                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                                    : 'border-slate-600 bg-slate-800 text-slate-300'
                                }`}
                              >
                                {repo.private ? 'Private' : 'Public'}
                              </span>
                              {importedSlug && (
                                <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                  Imported as {importedSlug}
                                </span>
                              )}
                            </div>
                            {repo.description && (
                              <p className="mt-0.5 line-clamp-1 text-xs text-slate-400">
                                {repo.description}
                              </p>
                            )}
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                              <span className="inline-flex items-center gap-1">
                                <svg
                                  viewBox="0 0 16 16"
                                  aria-hidden="true"
                                  className="h-3 w-3 fill-current"
                                >
                                  <path d="M5 3.25a.75.75 0 1 1 1.5 0 .75.75 0 0 1-1.5 0Zm0 2.122a2.25 2.25 0 1 0 1.5 0v1.836c.6.32 1.2.32 1.8.32.4 0 .8-.05 1.2-.15V6.35a2.25 2.25 0 1 0-1.5 0v1.03c-.4.05-.8.02-1.2-.08V5.372ZM10.5 3.25a.75.75 0 1 1 1.5 0 .75.75 0 0 1-1.5 0Zm0 6a.75.75 0 1 1 1.5 0 .75.75 0 0 1-1.5 0Z" />
                                </svg>
                                {repo.defaultBranch}
                              </span>
                              {repo.language && (
                                <span className="inline-flex items-center rounded border border-cyan-500/20 bg-cyan-500/10 px-1.5 py-0.5 text-cyan-300">
                                  {repo.language}
                                </span>
                              )}
                              {repo.updatedAt && (
                                <span>Updated {formatUpdated(repo.updatedAt)}</span>
                              )}
                            </div>
                          </div>
                          {isSelected && (
                            <span className="mt-0.5 text-cyan-300" aria-hidden="true">
                              ✓
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>

          {selectedRepo && existingImportedSlug && !allowDuplicate && (
            <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
              <p className="text-sm text-emerald-200">
                Already imported as{' '}
                <code className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-100">
                  {existingImportedSlug}
                </code>
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenSiteDetails(existingImportedSlug)}
                  className="inline-flex items-center rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                >
                  Open Site Details
                </button>
                <button
                  type="button"
                  onClick={() => void deployExisting()}
                  disabled={dispatching}
                  className="inline-flex items-center rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-amber-950 transition hover:bg-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {dispatching ? 'Deploying…' : 'Deploy Now'}
                </button>
              </div>
              <label className="mt-3 flex cursor-pointer items-start gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={allowDuplicate}
                  onChange={(event) => setAllowDuplicate(event.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 accent-emerald-500"
                />
                <span>Import another copy under a new slug</span>
              </label>
            </div>
          )}

          {showImportForm && (
            <div className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {detecting ? (
                  <span className="text-xs text-slate-400">
                    Detecting framework and build settings…
                  </span>
                ) : (frameworkLabel || framework) ? (
                  <>
                    <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                      {frameworkLabel || framework}
                    </span>
                    {selectedRepo && (
                      <span className="text-xs text-slate-500">
                        Detected from {selectedRepo.defaultBranch}
                      </span>
                    )}
                  </>
                ) : null}
              </div>
              {detectError && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  {detectError}
                </div>
              )}
              {detectionNotes.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-slate-500">
                  {detectionNotes.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor={`${baseId}-branch`}
                    className="mb-1 block text-xs font-medium text-slate-400"
                  >
                    Branch
                  </label>
                  <input
                    id={`${baseId}-branch`}
                    type="text"
                    value={branch}
                    onChange={(event) => setBranch(event.target.value)}
                    placeholder="main"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/30"
                  />
                </div>

                <div>
                  <label
                    htmlFor={`${baseId}-slug`}
                    className="mb-1 block text-xs font-medium text-slate-400"
                  >
                    Site slug
                  </label>
                  <input
                    id={`${baseId}-slug`}
                    type="text"
                    value={slug}
                    onChange={(event) => setSlug(event.target.value)}
                    placeholder="my-site"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/30"
                  />
                  <div className="mt-1 min-h-[1rem] text-xs" aria-live="polite">
                    {slugCheck.status === 'checking' && (
                      <span className="text-slate-400">Checking slug…</span>
                    )}
                    {slugCheck.status === 'done' && slugCheck.available && (
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        ✓ Available
                      </span>
                    )}
                    {slugCheck.status === 'done' &&
                      !slugCheck.available &&
                      slugCheck.suggestedSlug && (
                        <span className="text-amber-300">
                          Slug taken —{' '}
                          <button
                            type="button"
                            onClick={() => setSlug(slugCheck.suggestedSlug || '')}
                            className="font-semibold underline decoration-dotted underline-offset-2 transition hover:text-amber-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                          >
                            Use {slugCheck.suggestedSlug}
                          </button>
                        </span>
                      )}
                    {slugCheck.status === 'error' && (
                      <span className="text-rose-300">{slugCheck.error}</span>
                    )}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor={`${baseId}-install`}
                    className="mb-1 block text-xs font-medium text-slate-400"
                  >
                    Install command
                  </label>
                  <input
                    id={`${baseId}-install`}
                    type="text"
                    value={installCommand}
                    onChange={(event) => setInstallCommand(event.target.value)}
                    placeholder="npm install"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/30"
                  />
                </div>

                <div>
                  <label
                    htmlFor={`${baseId}-build`}
                    className="mb-1 block text-xs font-medium text-slate-400"
                  >
                    Build command
                  </label>
                  <input
                    id={`${baseId}-build`}
                    type="text"
                    value={buildCommand}
                    onChange={(event) => setBuildCommand(event.target.value)}
                    placeholder="npm run build"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/30"
                  />
                </div>

                <div>
                  <label
                    htmlFor={`${baseId}-output`}
                    className="mb-1 block text-xs font-medium text-slate-400"
                  >
                    Output directory
                  </label>
                  <input
                    id={`${baseId}-output`}
                    type="text"
                    value={outputDir}
                    onChange={(event) => setOutputDir(event.target.value)}
                    placeholder="dist"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/30"
                  />
                </div>

                <div className="flex items-end">
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
                    <input
                      type="checkbox"
                      checked={enablePreviews}
                      onChange={(event) => setEnablePreviews(event.target.checked)}
                      className="h-4 w-4 rounded border-slate-600 bg-slate-950 accent-cyan-400"
                    />
                    <span>Deploy pull request previews</span>
                  </label>
                </div>
              </div>

              {existingImportedSlug && allowDuplicate && (
                <p className="text-xs text-slate-400">
                  The new site uses its own slug. The existing copy stays online as{' '}
                  <code className="text-slate-300">{existingImportedSlug}</code>.
                </p>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
                >
                  {error}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void importAndDeploy()}
                  disabled={importing || !canImport}
                  className="inline-flex items-center gap-2 rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950 shadow-lg shadow-cyan-500/20 transition hover:bg-cyan-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {importing ? 'Importing…' : 'Import & Deploy'}
                </button>
                {slugCheck.status === 'done' && !slugCheck.available && slugCheck.suggestedSlug && (
                  <button
                    type="button"
                    onClick={() => setSlug(slugCheck.suggestedSlug || '')}
                    className="inline-flex items-center rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                  >
                    Use {slugCheck.suggestedSlug}
                  </button>
                )}
              </div>
            </div>
          )}

          {error && !showImportForm && (
            <div
              role="alert"
              className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              {error}
            </div>
          )}

          {manualFallback && (
            <>
              <WorkflowFallbackCard
                owner={manualFallback.owner}
                repo={manualFallback.repo}
                branch={manualFallback.branch}
                workflowYaml={manualFallback.workflowYaml}
                oneClickAddUrl={manualFallback.oneClickAddUrl}
                reason={manualFallback.reason}
                onVerified={(result) => {
                  toast(
                    result.dispatched
                      ? `Workflow verified and deployed on ${manualFallback.branch}`
                      : 'Workflow found on GitHub'
                  );
                }}
              />
              <SecretsSyncBanner secretsResult={fallbackSecrets} className="mt-3" />
            </>
          )}

          {importResult && (
            <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-xs text-emerald-100">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">
                  Imported{' '}
                  <code className="rounded bg-emerald-500/15 px-1.5 py-0.5">
                    {importResult.slug}
                  </code>
                </span>
                <button
                  type="button"
                  onClick={() => onOpenSiteDetails(importResult.slug)}
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-100 transition hover:bg-emerald-500/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                >
                  Open Site Details
                </button>
              </div>
              <div className="mt-2 space-y-1 text-emerald-200/90">
                <div className="break-all">
                  Live URL:{' '}
                  <a
                    href={proxyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-emerald-100 underline decoration-emerald-400/60 underline-offset-2"
                  >
                    {proxyUrl}
                  </a>
                </div>
                <div className="break-all">
                  Workflow:{' '}
                  {importResult.workflowUrl ? (
                    <a
                      href={importResult.workflowUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-emerald-100 underline decoration-emerald-400/60 underline-offset-2"
                    >
                      {importResult.workflowPath} ↗
                    </a>
                  ) : (
                    <code className="rounded bg-emerald-500/15 px-1.5 py-0.5">
                      {importResult.workflowPath || '.github/workflows/shipdrop.yml'}
                    </code>
                  )}
                </div>
                {importResult.needsManualWorkflow ? null : (
                  <div>
                    {importResult.dispatched
                      ? 'Workflow dispatched. The placeholder page updates when the build finishes.'
                      : importResult.dispatchWarning
                        ? `Workflow committed, but the first run was not started: ${importResult.dispatchWarning}`
                        : 'Workflow committed. Push a commit or run it from the Actions tab.'}
                  </div>
                )}
              </div>
              <SecretsSyncBanner
                secretsResult={importResult.secretsResult}
                className="mt-3"
              />
              {importResult.needsManualWorkflow && importResult.workflowYaml ? (
                <WorkflowFallbackCard
                  owner={importResult.owner || selectedRepo?.owner || ''}
                  repo={importResult.repo || selectedRepo?.name || ''}
                  branch={
                    importResult.branch ||
                    importResult.github?.branch ||
                    branch.trim() ||
                    selectedRepo?.defaultBranch ||
                    'main'
                  }
                  workflowYaml={importResult.workflowYaml}
                  oneClickAddUrl={importResult.oneClickAddUrl}
                  reason={importResult.workflowReason}
                  onVerified={(result) => {
                    toast(
                      result.dispatched
                        ? `Workflow verified and deployed on ${importResult.branch || branch.trim() || 'main'}`
                        : 'Workflow found on GitHub'
                    );
                  }}
                />
              ) : null}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
