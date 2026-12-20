import { useCallback, useEffect, useState } from 'react';
import { db, type SiteMeta, type StorageConfigPayload } from '../db';
import { SecretsSyncBanner, type SecretsResult } from './SecretsSyncBanner';
import { WorkflowFallbackCard } from './WorkflowFallbackCard';

interface GitHubTabProps {
  slug: string;
  meta: SiteMeta;
  config?: StorageConfigPayload | null;
  updateMeta: (slug: string, patch: Partial<SiteMeta>) => Promise<void>;
  toast: (message: string) => void;
}

interface GithubStatus {
  ok?: boolean;
  configured: boolean;
  connected: boolean;
  user?: { login: string; name: string; avatarUrl: string };
}

interface RepoSummary {
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
  updatedAt: string;
  htmlUrl: string;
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

interface WorkflowPreview {
  path: string;
  yaml: string;
  requiredSecrets: Array<{ name: string; description: string }>;
}

interface RunSummary {
  id: number;
  runNumber: number;
  status: string;
  conclusion: string | null;
  event: string;
  headBranch: string;
  headSha: string;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
  displayTitle: string;
}

interface RunLogs {
  runId: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  name: string;
  headSha: string;
  jobs: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    startedAt: string | null;
    completedAt: string | null;
    htmlUrl: string;
    steps: Array<{
      number: number;
      name: string;
      status: string;
      conclusion: string | null;
      startedAt: string | null;
      completedAt: string | null;
    }>;
  }>;
  logs: Array<{ name: string; text: string }>;
}

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  return data;
}

export function GitHubTab({ slug, meta, config, updateMeta, toast }: GitHubTabProps) {
  const [status, setStatus] = useState<GithubStatus>({
    configured: false,
    connected: false,
  });
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [selectedRepo, setSelectedRepo] = useState(
    meta.githubOwner && meta.githubRepo ? `${meta.githubOwner}/${meta.githubRepo}` : ''
  );
  const [branch, setBranch] = useState(meta.branch || 'main');
  const [framework, setFramework] = useState(meta.framework || '');
  const [frameworkLabel, setFrameworkLabel] = useState('');
  const [detectionNotes, setDetectionNotes] = useState<string[]>([]);
  const [installCommand, setInstallCommand] = useState(meta.installCommand || '');
  const [buildCommand, setBuildCommand] = useState(meta.buildCommand || '');
  const [outputDir, setOutputDir] = useState(meta.outputDir || '.');
  const [enablePreviews, setEnablePreviews] = useState(meta.enablePreviews !== false);
  const [workflow, setWorkflow] = useState<WorkflowPreview | null>(null);
  const [manualWorkflow, setManualWorkflow] = useState<{
    owner: string;
    repo: string;
    branch: string;
    workflowYaml: string;
    oneClickAddUrl?: string;
    reason?: string;
  } | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [runLogs, setRunLogs] = useState<RunLogs | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [statusKind, setStatusKind] = useState<'ok' | 'err' | 'info' | ''>('');
  const [secretsResult, setSecretsResult] = useState<SecretsResult | null>(null);
  const [busy, setBusy] = useState('');

  const repoParts = selectedRepo.includes('/') ? selectedRepo.split('/') : null;
  const owner = repoParts?.[0] || '';
  const repo = repoParts?.[1] || '';

  const setMsg = (message: string, kind: 'ok' | 'err' | 'info' | '') => {
    setStatusMessage(message);
    setStatusKind(kind);
  };

  const loadRepoList = useCallback(async () => {
    try {
      const res = await fetch('/api/github/repos', { headers: { accept: 'application/json' } });
      const data = await readJson<RepoSummary[] | { repos?: RepoSummary[] }>(res);
      setRepos(Array.isArray(data) ? data : Array.isArray(data.repos) ? data.repos : []);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/github/status', { headers: { accept: 'application/json' } });
      const data = await readJson<GithubStatus>(res);
      setStatus(data);
      if (data.configured && data.connected) await loadRepoList();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    }
  }, [loadRepoList]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Sync repo selection into Dexie siteMeta.
  useEffect(() => {
    if (!selectedRepo && !meta.githubOwner && !meta.githubRepo) return;
    const [o, r] = selectedRepo.split('/');
    if (o === (meta.githubOwner || '') && r === (meta.githubRepo || '')) return;
    void updateMeta(slug, { githubOwner: o || undefined, githubRepo: r || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRepo]);

  const loadRuns = useCallback(async () => {
    if (!owner || !repo) return;
    setBusy('runs');
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/runs`,
        { headers: { accept: 'application/json' } }
      );
      const data = await readJson<RunSummary[] | { runs?: RunSummary[] }>(res);
      setRuns(Array.isArray(data) ? data : Array.isArray(data.runs) ? data.runs : []);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy('');
    }
  }, [owner, repo]);

  async function detectFramework() {
    if (!owner || !repo) {
      setMsg('Select a GitHub repository first (connect GitHub to list repos).', 'err');
      return;
    }
    setBusy('detect');
    setMsg('Detecting framework…', 'info');
    try {
      const q = branch.trim() ? `?branch=${encodeURIComponent(branch.trim())}` : '';
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/detect${q}`,
        { headers: { accept: 'application/json' } }
      );
      const data = await readJson<Detection>(res);
      setFramework(data.framework);
      setFrameworkLabel(data.label);
      setInstallCommand(data.installCommand || '');
      setBuildCommand(data.buildCommand || '');
      setOutputDir(data.outputDir || '.');
      setDetectionNotes(Array.isArray(data.notes) ? data.notes : data.notes ? [data.notes] : []);
      await updateMeta(slug, {
        githubOwner: owner,
        githubRepo: repo,
        branch: branch.trim() || 'main',
        framework: data.framework,
        installCommand: data.installCommand || '',
        buildCommand: data.buildCommand || '',
        outputDir: data.outputDir || '.',
        enablePreviews,
      });
      setMsg(`Detected ${data.label} (${data.packageManager}).`, 'ok');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy('');
    }
  }

  async function previewWorkflow() {
    setBusy('preview');
    try {
      const res = await fetch('/api/github/workflow/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slug,
          branch: branch.trim() || 'main',
          installCommand,
          buildCommand,
          outputDir,
          enablePreviews,
          shipdropUrl: window.location.origin,
        }),
      });
      const data = await readJson<WorkflowPreview>(res);
      setWorkflow(data);
      setMsg(`Generated ${data.path}`, 'ok');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy('');
    }
  }

  async function copyYaml() {
    if (!workflow) return;
    try {
      await navigator.clipboard.writeText(workflow.yaml);
      toast('Workflow YAML copied');
    } catch {
      toast('Could not copy to clipboard');
    }
  }

  async function commitWorkflow() {
    if (!owner || !repo) {
      setMsg('Select a GitHub repository first.', 'err');
      return;
    }
    setBusy('commit');
    setManualWorkflow(null);
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/workflow`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            slug,
            branch: branch.trim() || 'main',
            yaml: workflow?.yaml,
            installCommand,
            buildCommand,
            outputDir,
            enablePreviews,
            shipdropUrl: window.location.origin,
            ...(config ? { config } : {}),
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        path?: string;
        updated?: boolean;
        branch?: string;
        error?: string;
        code?: string;
        needsManualWorkflow?: boolean;
        workflowPath?: string;
        workflowYaml?: string;
        oneClickAddUrl?: string;
        secretsResult?: SecretsResult;
      };
      if (!res.ok || data.ok === false) {
        const message = data.error || `Request failed (HTTP ${res.status})`;
        if (
          data.needsManualWorkflow ||
          /resource not accessible by integration/i.test(message)
        ) {
          const fallbackBranch = data.branch || branch.trim() || 'main';
          let workflowYaml = data.workflowYaml || workflow?.yaml || '';
          if (!workflowYaml) {
            try {
              const previewRes = await fetch('/api/github/workflow/preview', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  slug,
                  branch: fallbackBranch,
                  installCommand,
                  buildCommand,
                  outputDir,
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
          setSecretsResult(data.secretsResult ?? null);
          setManualWorkflow({
            owner,
            repo,
            branch: fallbackBranch,
            workflowYaml,
            oneClickAddUrl: data.oneClickAddUrl,
            reason: message,
          });
          setMsg(
            'GitHub requires manual confirmation to add the workflow file. Use the card below.',
            'info'
          );
          return;
        }
        throw new Error(message);
      }
      setSecretsResult(data.secretsResult ?? null);
      setMsg(
        `${data.updated ? 'Updated' : 'Committed'} ${data.path} on ${data.branch || branch || 'main'}.`,
        'ok'
      );
      toast('Workflow committed');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy('');
    }
  }

  async function syncS3Secrets() {
    if (!owner || !repo) {
      setMsg('Select a GitHub repository first.', 'err');
      return;
    }
    if (!config) {
      setMsg('Select a storage profile first.', 'err');
      return;
    }
    setBusy('secrets');
    setSecretsResult(null);
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/sync-secrets`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        secretsResult?: SecretsResult;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || `Sync failed (HTTP ${res.status})`);
      const result = data.secretsResult ?? null;
      setSecretsResult(result);
      if (result?.needsManualSecrets) {
        setMsg('GitHub requires manual setup for the S3 secrets. See the prompt below.', 'info');
      } else if (result?.ok) {
        setMsg(`Synced ${result.synced.length} S3 secret(s) to GitHub Actions.`, 'ok');
        toast('S3 secrets synced');
      } else if (result?.failed?.length) {
        setMsg(`Synced ${result.synced.length} secret(s); ${result.failed.length} failed.`, 'info');
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy('');
    }
  }

  async function dispatchWorkflow() {
    if (!owner || !repo) {
      setMsg('Select a GitHub repository first.', 'err');
      return;
    }
    setBusy('dispatch');
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/dispatch`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ branch: branch.trim() || 'main' }),
        }
      );
      const data = await readJson<{ ref: string }>(res);
      setMsg(`Workflow dispatched on ${data.ref}.`, 'ok');
      toast('Workflow dispatched');
      setTimeout(() => {
        void loadRuns();
      }, 1200);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy('');
    }
  }

  async function viewRunLogs(runId: number) {
    if (!owner || !repo) return;
    setSelectedRunId(String(runId));
    setBusy('logs');
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/runs/${runId}/logs`,
        { headers: { accept: 'application/json' } }
      );
      const data = await readJson<RunLogs>(res);
      setRunLogs(data);
      try {
        await db.buildLogs.add({
          slug,
          runId,
          status: data.status,
          conclusion: data.conclusion,
          createdAt: new Date().toISOString(),
          logs: data,
          htmlUrl: data.htmlUrl,
        });
      } catch {
        // Caching logs is best-effort.
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy('');
    }
  }

  return (
    <div>
      <div className="row-between">
        <div>
          <h3>GitHub Connection</h3>
          {status.connected && status.user ? (
            <div className="row mt-sm">
              {status.user.avatarUrl && (
                <img
                  src={status.user.avatarUrl}
                  alt=""
                  width={26}
                  height={26}
                  style={{ borderRadius: 999 }}
                />
              )}
              <span className="badge active">Connected as {status.user.login}</span>
            </div>
          ) : status.configured ? (
            <p className="muted">Connect GitHub to browse repositories, commit workflows and view Actions logs.</p>
          ) : (
            <div className="alert warn mt-sm">
              GitHub OAuth is not configured on this server yet. Set <code>GITHUB_CLIENT_ID</code>,{' '}
              <code>GITHUB_CLIENT_SECRET</code>, and <code>GITHUB_OAUTH_SECRET</code>. Workflow YAML
              preview and copy still work without connecting GitHub.
            </div>
          )}
        </div>
        <div className="row">
          {status.configured && !status.connected && (
            <a className="btn primary" href="/api/github/login">
              Connect GitHub
            </a>
          )}
          {status.connected && (
            <button
              className="btn small ghost"
              type="button"
              onClick={async () => {
                await fetch('/api/github/logout', { method: 'POST' });
                setStatus((prev) => ({ ...prev, connected: false, user: undefined }));
                setRepos([]);
                toast('GitHub disconnected');
              }}
            >
              Disconnect
            </button>
          )}
        </div>
      </div>

      <div className="divider" />

      <h3>Repository &amp; Framework</h3>
      <div className="grid-2 mt-sm">
        <div className="field">
          <label htmlFor="ghRepo">GitHub Repository</label>
          <select
            id="ghRepo"
            value={selectedRepo}
            disabled={!status.connected}
            onChange={(e) => {
              const value = e.target.value;
              setSelectedRepo(value);
              const found = repos.find((r) => r.fullName === value);
              if (found) setBranch(found.defaultBranch || 'main');
            }}
          >
            <option value="">
              {status.connected ? '— Select a repository —' : '— Connect GitHub to select —'}
            </option>
            {repos.map((r) => (
              <option key={r.fullName} value={r.fullName}>
                {r.fullName}
                {r.private ? ' (private)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="ghBranch">Branch</label>
          <input
            id="ghBranch"
            type="text"
            placeholder="main"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="ghInstall">Install Command</label>
          <input
            id="ghInstall"
            type="text"
            placeholder="npm install"
            value={installCommand}
            onChange={(e) => setInstallCommand(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="ghBuild">Build Command</label>
          <input
            id="ghBuild"
            type="text"
            placeholder="npm run build"
            value={buildCommand}
            onChange={(e) => setBuildCommand(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="ghOutput">Output Directory</label>
          <input
            id="ghOutput"
            type="text"
            placeholder="dist"
            value={outputDir}
            onChange={(e) => setOutputDir(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="ghPreviews">Preview Deployments</label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input
              id="ghPreviews"
              type="checkbox"
              checked={enablePreviews}
              onChange={(e) => setEnablePreviews(e.target.checked)}
              style={{ width: 16, height: 16 }}
            />
            Deploy previews on pull requests
          </label>
        </div>
      </div>

      <div className="row mt">
        <button
          className="btn"
          type="button"
          disabled={!status.connected || !owner || !repo || busy === 'detect'}
          onClick={detectFramework}
        >
          {busy === 'detect' ? 'Detecting…' : 'Detect Framework'}
        </button>
        {(frameworkLabel || framework) && (
          <span className="badge amber">
            {frameworkLabel || framework}
          </span>
        )}
      </div>
      {detectionNotes.length > 0 && (
        <ul className="muted mt-sm" style={{ paddingLeft: 18, margin: '8px 0 0' }}>
          {detectionNotes.map((note, i) => (
            <li key={i}>{note}</li>
          ))}
        </ul>
      )}

      <div className="divider" />

      <h3>ShipDrop Workflow</h3>
      <p className="muted">
        Generates <code>.github/workflows/shipdrop.yml</code> for this repository. The workflow
        deploys versioned sites and pull-request previews with the AWS CLI.
      </p>
      <div className="row mt-sm">
        <button className="btn primary" type="button" disabled={busy === 'preview'} onClick={previewWorkflow}>
          {busy === 'preview' ? 'Generating…' : 'Preview Workflow YAML'}
        </button>
        <button
          className="btn"
          type="button"
          disabled={!status.connected || !owner || !repo || busy === 'commit'}
          onClick={commitWorkflow}
        >
          {busy === 'commit' ? 'Committing…' : 'Commit .github/workflows/shipdrop.yml'}
        </button>
        <button
          className="btn amber"
          type="button"
          disabled={!status.connected || !owner || !repo || busy === 'dispatch'}
          onClick={dispatchWorkflow}
        >
          {busy === 'dispatch' ? 'Dispatching…' : 'Deploy Now'}
        </button>
        <button
          className="btn"
          type="button"
          disabled={!status.connected || !owner || !repo || !config || busy === 'secrets'}
          onClick={() => void syncS3Secrets()}
        >
          {busy === 'secrets' ? 'Syncing secrets…' : 'Sync S3 Secrets to GitHub'}
        </button>
      </div>

      <SecretsSyncBanner secretsResult={secretsResult} className="mt-4" />

      {manualWorkflow && (
        <WorkflowFallbackCard
          owner={manualWorkflow.owner}
          repo={manualWorkflow.repo}
          branch={manualWorkflow.branch}
          workflowYaml={manualWorkflow.workflowYaml}
          oneClickAddUrl={manualWorkflow.oneClickAddUrl}
          reason={manualWorkflow.reason}
          onVerified={(result) => {
            if (result.dispatched) {
              setMsg(
                `Workflow verified and deploy started on ${manualWorkflow.branch}.`,
                'ok'
              );
              toast('Workflow verified and dispatched');
              setTimeout(() => {
                void loadRuns();
              }, 1200);
            } else {
              setMsg(
                `Workflow found on ${manualWorkflow.branch}, but dispatch did not start yet: ${
                  result.dispatchWarning || 'GitHub is still indexing it. Try Deploy Now in a moment.'
                }`,
                'info'
              );
            }
          }}
        />
      )}

      {workflow && (
        <>
          <div className="row-between mt">
            <div className="muted">
              <code>{workflow.path}</code>
            </div>
            <button className="btn small" type="button" onClick={copyYaml}>
              Copy YAML
            </button>
          </div>
          <pre className="code-box mt-sm">{workflow.yaml}</pre>
          <div className="mt-sm">
            <div className="muted" style={{ fontWeight: 700, textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.06em' }}>
              Required GitHub Secrets
            </div>
            <ul className="muted" style={{ paddingLeft: 18, margin: '6px 0 0' }}>
              {workflow.requiredSecrets.map((secret) => (
                <li key={secret.name}>
                  <code>{secret.name}</code> — {secret.description}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}

      <div className="divider" />

      <div className="row-between">
        <h3>Build Runs &amp; Logs</h3>
        <button
          className="btn small"
          type="button"
          disabled={!status.connected || !owner || !repo || busy === 'runs'}
          onClick={loadRuns}
        >
          {busy === 'runs' ? 'Loading…' : '↻ Load Runs'}
        </button>
      </div>
      {!status.connected && (
        <p className="muted mt-sm">Connect GitHub and select a repository to load workflow runs.</p>
      )}
      {status.connected && runs.length === 0 && (
        <div className="empty">No runs loaded yet. Click “Load Runs”.</div>
      )}
      {runs.length > 0 && (
        <div className="list-rows mt-sm">
          {runs.map((run) => (
            <div className="list-row" key={run.id}>
              <div>
                <div>
                  <strong>#{run.runNumber}</strong> {run.displayTitle}{' '}
                  <span className={`badge ${run.conclusion === 'success' ? 'active' : 'muted'}`}>
                    {run.conclusion || run.status}
                  </span>
                </div>
                <div className="muted">
                  {run.event} · {run.headBranch} · {run.headSha.slice(0, 7)}
                </div>
              </div>
              <div className="row">
                <button
                  className="btn small"
                  type="button"
                  disabled={busy === 'logs'}
                  onClick={() => viewRunLogs(run.id)}
                >
                  {selectedRunId === String(run.id) ? 'Viewing logs' : 'View Logs'}
                </button>
                {run.htmlUrl && (
                  <a className="btn small ghost" href={run.htmlUrl} target="_blank" rel="noreferrer">
                    GitHub ↗
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {runLogs && (
        <div className="mt">
          <div className="row-between">
            <strong>
              Run #{runLogs.runId} · {runLogs.conclusion || runLogs.status || 'unknown'}
            </strong>
            {runLogs.htmlUrl && (
              <a href={runLogs.htmlUrl} target="_blank" rel="noreferrer">
                Open on GitHub ↗
              </a>
            )}
          </div>
          <div className="list-rows mt-sm">
            {runLogs.jobs.map((job) => (
              <div className="list-row" key={job.id} style={{ alignItems: 'flex-start' }}>
                <div style={{ width: '100%' }}>
                  <div>
                    <strong>{job.name}</strong>{' '}
                    <span className={`badge ${job.conclusion === 'success' ? 'active' : 'muted'}`}>
                      {job.conclusion || job.status}
                    </span>
                  </div>
                  <div className="muted" style={{ marginTop: 4 }}>
                    {job.steps.map((step) => (
                      <div key={`${job.id}-${step.number}`} style={{ padding: '2px 0' }}>
                        {step.conclusion === 'success' ? '✓' : step.conclusion === 'failure' ? '✕' : '•'}{' '}
                        {step.number}. {step.name}{' '}
                        <span className="muted">{step.status}{step.conclusion ? ` / ${step.conclusion}` : ''}</span>
                        {step.startedAt && <span className="muted"> · {new Date(step.startedAt).toLocaleTimeString()}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
          {runLogs.logs.map((log) => (
            <div key={log.name} className="mt-sm">
              <div className="muted">{log.name}</div>
              <pre className="log-box mt-sm">{log.text || '(empty log)'}</pre>
            </div>
          ))}
          {runLogs.logs.length === 0 && (
            <p className="muted mt-sm">Step statuses loaded. Raw log archive is not available yet.</p>
          )}
        </div>
      )}

      {statusMessage && <div className={`status ${statusKind}`}>{statusMessage}</div>}
    </div>
  );
}
