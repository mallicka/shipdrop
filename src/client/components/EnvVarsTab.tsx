import { useCallback, useEffect, useRef, useState } from 'react';
import type { SiteMeta, StorageConfigPayload } from '../db';
import { SecretsSyncBanner, type SecretsResult } from './SecretsSyncBanner';
import { WorkflowFallbackCard } from './WorkflowFallbackCard';

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface EnvVarsGithubLink {
  owner: string;
  repo: string;
  fullName: string;
  branch?: string;
  workflowPath?: string;
  framework?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDir?: string;
  enablePreviews?: boolean;
}

interface EnvVarsTabProps {
  slug: string;
  config: StorageConfigPayload | null;
  github?: EnvVarsGithubLink | null;
  meta: SiteMeta;
  onCountChange?: (count: number) => void;
  toast: (message: string) => void;
}

interface EnvRow {
  id: number;
  key: string;
  value: string;
  show: boolean;
}

interface ManualSyncState {
  reason: string;
  githubVariablesUrl: string;
  dotenvText: string;
}

interface ManualWorkflowState {
  owner: string;
  repo: string;
  branch: string;
  workflowYaml: string;
  oneClickAddUrl?: string;
  reason?: string;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const field = document.createElement('textarea');
      field.value = text;
      field.setAttribute('readonly', '');
      field.style.position = 'fixed';
      field.style.top = '0';
      field.style.opacity = '0';
      document.body.append(field);
      field.select();
      const ok = document.execCommand('copy');
      field.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function buildDotenv(envVars: Record<string, string>): string {
  return Object.keys(envVars)
    .sort()
    .map((key) => {
      const value = String(envVars[key] ?? '');
      if (value === '' || /[\s#"'\\]/.test(value)) {
        return `${key}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
      }
      return `${key}=${value}`;
    })
    .join('\n');
}

function parseDotenvBlock(text: string): {
  entries: Array<[string, string]>;
  invalid: string[];
} {
  const entries: Array<[string, string]> = [];
  const invalid: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = withoutExport.indexOf('=');
    if (eq <= 0) {
      invalid.push(line);
      continue;
    }
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (!ENV_KEY_PATTERN.test(key)) {
      invalid.push(line);
      continue;
    }
    entries.push([key, value.replace(/\r/g, '')]);
  }
  return { entries, invalid };
}

export function EnvVarsTab({
  slug,
  config,
  github,
  meta,
  onCountChange,
  toast,
}: EnvVarsTabProps) {
  const nextRowId = useRef(1);
  const [rows, setRows] = useState<EnvRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [messageKind, setMessageKind] = useState<'ok' | 'err' | 'info' | ''>('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkMessage, setBulkMessage] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [manualSync, setManualSync] = useState<ManualSyncState | null>(null);
  const [manualWorkflow, setManualWorkflow] = useState<ManualWorkflowState | null>(null);
  const [secretsResult, setSecretsResult] = useState<SecretsResult | null>(null);
  const [githubMessage, setGithubMessage] = useState('');
  const [githubMessageKind, setGithubMessageKind] = useState<'ok' | 'err' | 'info' | ''>('');

  const makeRow = (key = '', value = ''): EnvRow => ({
    id: nextRowId.current++,
    key,
    value,
    show: false,
  });

  const setMsg = (text: string, kind: 'ok' | 'err' | 'info' | '') => {
    setMessage(text);
    setMessageKind(kind);
  };

  const setGithubMsg = (text: string, kind: 'ok' | 'err' | 'info' | '') => {
    setGithubMessage(text);
    setGithubMessageKind(kind);
  };

  const loadEnv = useCallback(async () => {
    if (!config) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/sites/${encodeURIComponent(slug)}/env/get`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        envVars?: Record<string, string>;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
      const envVars = data.envVars && typeof data.envVars === 'object' ? data.envVars : {};
      const nextRows = Object.keys(envVars)
        .sort()
        .map((key) => makeRow(key, String(envVars[key] ?? '')));
      setRows(nextRows.length > 0 ? nextRows : []);
      onCountChange?.(Object.keys(envVars).length);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setLoading(false);
      setLoaded(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, slug]);

  useEffect(() => {
    setManualSync(null);
    setManualWorkflow(null);
    setSecretsResult(null);
    setGithubMsg('', '');
    setMsg('', '');
    void loadEnv();
  }, [loadEnv]);

  function collectEnvVars(): { envVars: Record<string, string>; error: string } {
    const envVars: Record<string, string> = {};
    for (const row of rows) {
      const key = row.key.trim();
      if (!key && row.value === '') continue;
      if (!ENV_KEY_PATTERN.test(key)) {
        return {
          envVars: {},
          error: key
            ? `Invalid key "${key}". Use letters, numbers, and underscores, starting with a letter or underscore.`
            : 'Every variable with a value needs a valid key.',
        };
      }
      envVars[key] = row.value.replace(/\r/g, '');
    }
    return { envVars, error: '' };
  }

  function addRow() {
    setRows((prev) => [...prev, makeRow()]);
  }

  function updateRow(id: number, patch: Partial<EnvRow>) {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function removeRow(id: number) {
    setRows((prev) => prev.filter((row) => row.id !== id));
  }

  function parseAndMerge() {
    const parsed = parseDotenvBlock(bulkText);
    if (parsed.entries.length === 0 && parsed.invalid.length === 0) {
      setBulkMessage('No KEY=value lines found.');
      return;
    }
    setRows((prev) => {
      const next = [...prev];
      for (const [key, value] of parsed.entries) {
        const existing = next.find((row) => row.key.trim() === key);
        if (existing) {
          next[next.indexOf(existing)] = { ...existing, value };
        } else {
          next.push(makeRow(key, value));
        }
      }
      const blank = next.find((row) => !row.key.trim() && row.value === '');
      return blank && next.length > 1 ? next.filter((row) => row !== blank) : next;
    });
    setBulkText('');
    setBulkMessage(
      parsed.invalid.length > 0
        ? `Merged ${parsed.entries.length} variable(s). Skipped ${parsed.invalid.length} invalid line(s).`
        : `Merged ${parsed.entries.length} variable(s).`
    );
  }

  async function saveEnvVars(): Promise<Record<string, string> | null> {
    if (!config) {
      setMsg('Select a storage profile first.', 'err');
      return null;
    }
    const { envVars, error } = collectEnvVars();
    if (error) {
      setMsg(error, 'err');
      return null;
    }
    setSaving(true);
    setMsg('', '');
    try {
      const res = await fetch(`/api/sites/${encodeURIComponent(slug)}/env`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config, envVars }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        envVars?: Record<string, string>;
        count?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
      const saved = data.envVars && typeof data.envVars === 'object' ? data.envVars : envVars;
      const keys = Object.keys(saved).sort();
      setRows(keys.map((key) => makeRow(key, String(saved[key] ?? ''))));
      onCountChange?.(keys.length);
      setMsg(`Saved ${keys.length} environment variable(s).`, 'ok');
      toast('Environment variables saved');
      return saved;
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function copyDotenv() {
    const { envVars, error } = collectEnvVars();
    if (error) {
      setMsg(error, 'err');
      return;
    }
    const ok = await copyToClipboard(buildDotenv(envVars));
    if (ok) toast('.env copied');
    else toast('Could not copy to clipboard');
  }

  async function syncGithub() {
    if (!github?.owner || !github?.repo) return;
    const { envVars, error } = collectEnvVars();
    if (error) {
      setGithubMsg(error, 'err');
      return;
    }
    setSyncing(true);
    setGithubMsg('', '');
    setManualSync(null);
    setManualWorkflow(null);
    setSecretsResult(null);
    try {
      const syncRes = await fetch(
        `/api/github/repos/${encodeURIComponent(github.owner)}/${encodeURIComponent(github.repo)}/sync-env`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config, slug, envVars }),
        }
      );
      const syncData = (await syncRes.json().catch(() => ({}))) as {
        ok?: boolean;
        synced?: string[];
        created?: string[];
        updated?: string[];
        needsManualSync?: boolean;
        reason?: string;
        githubVariablesUrl?: string;
        dotenvText?: string;
        error?: string;
      };
      if (!syncRes.ok && syncRes.status !== 200) {
        throw new Error(syncData.error || `Sync failed (HTTP ${syncRes.status})`);
      }
      if (syncData.needsManualSync) {
        const url =
          syncData.githubVariablesUrl ||
          `https://github.com/${encodeURIComponent(github.owner)}/${encodeURIComponent(github.repo)}/settings/variables/actions`;
        setManualSync({
          reason: syncData.reason || 'GitHub requires manual confirmation for Actions variables.',
          githubVariablesUrl: url,
          dotenvText: syncData.dotenvText || buildDotenv(envVars),
        });
        setGithubMsg(
          'GitHub requires manual sync for Actions variables. Use the prompt below.',
          'info'
        );
      } else if (syncData.error) {
        throw new Error(syncData.error);
      } else {
        const synced = Array.isArray(syncData.synced) ? syncData.synced : Object.keys(envVars);
        setGithubMsg(`Synced ${synced.length} variable(s) to GitHub Actions.`, 'ok');
      }

      const branch = github.branch || meta.branch || 'main';
      const workflowRes = await fetch(
        `/api/github/repos/${encodeURIComponent(github.owner)}/${encodeURIComponent(github.repo)}/workflow`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            slug,
            branch,
            installCommand: github.installCommand ?? meta.installCommand ?? '',
            buildCommand: github.buildCommand ?? meta.buildCommand ?? '',
            outputDir: github.outputDir ?? meta.outputDir ?? '.',
            enablePreviews: github.enablePreviews ?? meta.enablePreviews ?? true,
            shipdropUrl: window.location.origin,
            config,
          }),
        }
      );
      const workflowData = (await workflowRes.json().catch(() => ({}))) as {
        ok?: boolean;
        path?: string;
        updated?: boolean;
        branch?: string;
        error?: string;
        needsManualWorkflow?: boolean;
        workflowPath?: string;
        workflowYaml?: string;
        oneClickAddUrl?: string;
        secretsResult?: SecretsResult;
      };
      setSecretsResult(workflowData.secretsResult ?? null);
      if (!workflowRes.ok || workflowData.ok === false) {
        const reason = workflowData.error || `Request failed (HTTP ${workflowRes.status})`;
        if (
          workflowData.needsManualWorkflow ||
          /resource not accessible by integration/i.test(reason)
        ) {
          setManualWorkflow({
            owner: github.owner,
            repo: github.repo,
            branch: workflowData.branch || branch,
            workflowYaml: workflowData.workflowYaml || '',
            oneClickAddUrl: workflowData.oneClickAddUrl,
            reason,
          });
          setGithubMsg(
            'GitHub requires manual confirmation to add the workflow file. Use the card below.',
            'info'
          );
        } else {
          throw new Error(reason);
        }
      } else {
        setGithubMsg(
          `${syncData.needsManualSync ? 'Variables need manual sync. ' : ''}Updated ${workflowData.path || '.github/workflows/shipdrop.yml'} on ${workflowData.branch || branch}.`,
          syncData.needsManualSync ? 'info' : 'ok'
        );
        toast('GitHub workflow updated');
      }
    } catch (err) {
      setGithubMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setSyncing(false);
    }
  }

  const githubLinked = Boolean(github?.owner && github?.repo);

  return (
    <div className="space-y-4 text-xs text-slate-200">
      <div className="rounded-2xl border border-cyan-400/30 bg-cyan-400/10 p-4 text-cyan-50">
        <h3 className="text-sm font-semibold tracking-tight text-cyan-100">
          One set of environment variables
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-cyan-100/90">
          One set of environment variables shared across both GitHub Actions builds (
          <code className="rounded bg-cyan-400/15 px-1 py-0.5 text-cyan-50">{'${{ vars.KEY }}'}</code>
          ) and all versioned drops (live site, versions, and previews via{' '}
          <code className="rounded bg-cyan-400/15 px-1 py-0.5 text-cyan-50">
            window.__SHIPDROP_ENV__
          </code>
          ).
        </p>
      </div>

      <div>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-100">Variables</h3>
          {loading ? <span className="text-[11px] text-slate-400">Loading…</span> : null}
        </div>

        {loaded && rows.length === 0 ? (
          <div className="mt-2 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-3 text-xs text-slate-400">
            No environment variables yet. Add one below or paste a .env block.
          </div>
        ) : null}

        <div className="mt-2 space-y-2">
          {rows.map((row) => {
            const trimmedKey = row.key.trim();
            const keyValid = ENV_KEY_PATTERN.test(trimmedKey);
            const showInvalid = trimmedKey.length > 0 && !keyValid;
            const showEmptyInvalid = trimmedKey.length === 0 && row.value !== '';
            return (
              <div
                key={row.id}
                className="flex flex-col gap-2 rounded-xl border border-slate-700/60 bg-slate-900/50 p-2.5 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <input
                    type="text"
                    aria-label="Variable key"
                    placeholder="API_KEY"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    value={row.key}
                    onChange={(e) => updateRow(row.id, { key: e.target.value })}
                    className={`w-44 shrink-0 rounded-lg border bg-slate-950/70 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none transition focus:ring-2 ${
                      showInvalid || showEmptyInvalid
                        ? 'border-rose-400/60 focus:ring-rose-300/40'
                        : keyValid
                          ? 'border-emerald-400/40 focus:ring-emerald-300/30'
                          : 'border-slate-700 focus:ring-cyan-300/30'
                    }`}
                  />
                  <span
                    className={`text-[11px] font-semibold ${
                      showInvalid || showEmptyInvalid
                        ? 'text-rose-300'
                        : keyValid
                          ? 'text-emerald-300'
                          : 'text-slate-500'
                    }`}
                    title={
                      showInvalid || showEmptyInvalid
                        ? 'Use letters, numbers, and underscores, starting with a letter or underscore.'
                        : keyValid
                          ? 'Valid key'
                          : 'Enter a key'
                    }
                  >
                    {showInvalid || showEmptyInvalid ? '!' : keyValid ? '✓' : '•'}
                  </span>
                </div>
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <input
                    type={row.show ? 'text' : 'password'}
                    aria-label="Variable value"
                    placeholder="value"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    value={row.value}
                    onChange={(e) => updateRow(row.id, { value: e.target.value })}
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none transition focus:border-cyan-300/50 focus:ring-2 focus:ring-cyan-300/30"
                  />
                  <button
                    type="button"
                    onClick={() => updateRow(row.id, { show: !row.show })}
                    className="rounded-lg border border-slate-700 bg-slate-800/70 px-2 py-1.5 text-[11px] font-medium text-slate-300 transition hover:bg-slate-700/70"
                    title={row.show ? 'Hide value' : 'Show value'}
                  >
                    {row.show ? 'Hide' : 'Show'}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeRow(row.id)}
                    className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-2 py-1.5 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/20"
                    title="Delete variable"
                  >
                    ✕
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={addRow}
            className="rounded-lg border border-slate-600 bg-slate-800/70 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:bg-slate-700/70"
          >
            + Add Variable
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-700/60 bg-slate-900/50">
        <button
          type="button"
          onClick={() => setBulkOpen((open) => !open)}
          aria-expanded={bulkOpen}
          className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs font-semibold text-slate-100"
        >
          <span>Bulk Paste .env</span>
          <span className="text-slate-400">{bulkOpen ? '▾' : '▸'}</span>
        </button>
        {bulkOpen ? (
          <div className="border-t border-slate-700/60 p-3">
            <textarea
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              rows={5}
              spellCheck={false}
              placeholder={'API_KEY=abc123\n# comments and blank lines are ignored\nSTRIPE_KEY="sk_live_..."'}
              className="w-full resize-y rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-300/50 focus:ring-2 focus:ring-cyan-300/30"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={parseAndMerge}
                className="rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-300"
              >
                Parse &amp; Merge
              </button>
              {bulkMessage ? (
                <span className="text-[11px] text-slate-300">{bulkMessage}</span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void saveEnvVars()}
          disabled={saving || !config}
          className="rounded-lg bg-emerald-400 px-3.5 py-2 text-xs font-semibold text-emerald-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save Env Vars'}
        </button>
        <button
          type="button"
          onClick={() => void copyDotenv()}
          className="rounded-lg border border-slate-600 bg-slate-800/70 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700/70"
        >
          Copy .env
        </button>
      </div>

      {message ? (
        <div
          role="status"
          aria-live="polite"
          className={`text-xs ${
            messageKind === 'ok'
              ? 'text-emerald-300'
              : messageKind === 'err'
                ? 'text-rose-300'
                : 'text-sky-300'
          }`}
        >
          {message}
        </div>
      ) : null}

      <div className="rounded-xl border border-slate-700/60 bg-slate-900/50 p-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          Versioned drops runtime snippet
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <code className="rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 font-mono text-xs text-cyan-200">
            window.__SHIPDROP_ENV__.&lt;KEY&gt;
          </code>
          <span className="text-[11px] text-slate-400">
            Available on the live site, every version, and every preview.
          </span>
        </div>
      </div>

      {githubLinked ? (
        <div className="rounded-2xl border border-violet-400/30 bg-violet-500/10 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-violet-100">
                GitHub Actions
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-violet-100/85">
                Sync these variables to GitHub Actions Repository Variables and update{' '}
                <code className="rounded bg-violet-400/15 px-1 py-0.5 text-violet-50">
                  .github/workflows/shipdrop.yml
                </code>{' '}
                with the build <code className="text-violet-50">env:</code> block.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void syncGithub()}
              disabled={syncing}
              className="rounded-lg bg-violet-400 px-3.5 py-2 text-xs font-semibold text-violet-950 shadow-lg shadow-violet-500/20 transition hover:bg-violet-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {syncing ? 'Syncing…' : 'Sync to GitHub Actions & Update Workflow'}
            </button>
          </div>

          {githubMessage ? (
            <div
              role="status"
              aria-live="polite"
              className={`mt-2 text-xs ${
                githubMessageKind === 'ok'
                  ? 'text-emerald-300'
                  : githubMessageKind === 'err'
                    ? 'text-rose-300'
                    : 'text-violet-100'
              }`}
            >
              {githubMessage}
            </div>
          ) : null}

          <SecretsSyncBanner secretsResult={secretsResult} className="mt-3" />

          {manualSync ? (
            <div className="mt-3 rounded-xl border border-amber-400/40 bg-amber-400/10 p-3 text-amber-50">
              <p className="text-xs leading-relaxed">
                GitHub blocked automatic variable sync:{' '}
                <code className="rounded bg-amber-400/15 px-1 py-0.5">{manualSync.reason}</code>
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <a
                  href={manualSync.githubVariablesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-amber-950 transition hover:bg-amber-300"
                >
                  Open GitHub Actions Variables ↗
                </a>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(manualSync.dotenvText);
                    toast(ok ? '.env copied' : 'Could not copy to clipboard');
                  }}
                  className="inline-flex items-center rounded-lg border border-amber-300/40 bg-amber-300/10 px-3 py-1.5 text-xs font-semibold text-amber-100 transition hover:bg-amber-300/20"
                >
                  Copy .env
                </button>
              </div>
            </div>
          ) : null}

          {manualWorkflow ? (
            <WorkflowFallbackCard
              owner={manualWorkflow.owner}
              repo={manualWorkflow.repo}
              branch={manualWorkflow.branch}
              workflowYaml={manualWorkflow.workflowYaml}
              oneClickAddUrl={manualWorkflow.oneClickAddUrl}
              reason={manualWorkflow.reason}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
