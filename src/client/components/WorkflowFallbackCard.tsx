import { useEffect, useId, useRef, useState } from 'react';

export interface WorkflowFallbackCardProps {
  owner: string;
  repo: string;
  branch: string;
  workflowYaml: string;
  oneClickAddUrl?: string;
  reason?: string;
  onVerified?: (result: {
    ok: true;
    exists: true;
    dispatched: boolean;
    dispatchWarning?: string;
  }) => void;
}

function buildNewWorkflowUrl(input: {
  owner: string;
  repo: string;
  branch: string;
  workflowYaml: string;
}): string {
  return `https://github.com/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/new/${encodeURIComponent(input.branch)}?filename=${encodeURIComponent('.github/workflows/shipdrop.yml')}&value=${encodeURIComponent(input.workflowYaml)}&message=${encodeURIComponent('chore: add ShipDrop deploy workflow')}`;
}

async function copyText(text: string): Promise<boolean> {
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

export function WorkflowFallbackCard({
  owner,
  repo,
  branch,
  workflowYaml,
  oneClickAddUrl,
  reason,
  onVerified,
}: WorkflowFallbackCardProps) {
  const [copied, setCopied] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(
    null
  );
  const copiedTimer = useRef<number | null>(null);
  const yamlId = useId();

  useEffect(() => {
    return () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  const effectiveBranch = branch.trim() || 'main';
  const href =
    oneClickAddUrl ||
    (owner && repo && workflowYaml
      ? buildNewWorkflowUrl({ owner, repo, branch: effectiveBranch, workflowYaml })
      : '');

  async function handleCopy() {
    const ok = await copyText(workflowYaml);
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    if (ok) {
      setCopied(true);
      setFeedback({ kind: 'ok', text: 'YAML copied to clipboard.' });
      copiedTimer.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimer.current = null;
      }, 2000);
    } else {
      setCopied(false);
      setFeedback({
        kind: 'err',
        text: 'Copy failed. Open the YAML preview below and copy it manually.',
      });
    }
  }

  async function handleVerify() {
    if (!owner || !repo) {
      setFeedback({ kind: 'err', text: 'Select a repository first.' });
      return;
    }
    setVerifying(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/verify-and-deploy`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ branch: effectiveBranch }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        exists?: boolean;
        dispatched?: boolean;
        dispatchWarning?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setFeedback({
          kind: 'err',
          text:
            data.error ||
            `Workflow file .github/workflows/shipdrop.yml not found on branch ${effectiveBranch} yet. Click Add Workflow on GitHub and commit it first.`,
        });
        return;
      }
      if (data.dispatched) {
        setFeedback({
          kind: 'ok',
          text: `Workflow found on ${effectiveBranch} and deploy started.`,
        });
      } else {
        setFeedback({
          kind: 'info',
          text: `Workflow found on ${effectiveBranch}, but GitHub could not start it yet: ${
            data.dispatchWarning || 'GitHub is still indexing the workflow file. Try Deploy Now in a moment.'
          }`,
        });
      }
      onVerified?.({
        ok: true,
        exists: true,
        dispatched: Boolean(data.dispatched),
        ...(data.dispatchWarning ? { dispatchWarning: data.dispatchWarning } : {}),
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="mt-4 rounded-2xl border border-amber-400/40 bg-amber-400/10 p-4 text-xs text-amber-50 shadow-lg shadow-black/20">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold tracking-tight text-amber-100">
          Add ShipDrop Workflow on GitHub
        </h3>
        <span className="rounded-full border border-amber-300/30 bg-amber-300/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
          Manual step
        </span>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-amber-100/90">
        GitHub blocked automatic creation of{' '}
        <code className="rounded bg-amber-400/15 px-1 py-0.5 text-amber-50">
          .github/workflows/shipdrop.yml
        </code>
        . GitHub requires manual confirmation, or the{' '}
        <span className="font-semibold text-amber-100">Workflows: Read &amp; write</span>{' '}
        permission, to create workflow files.
      </p>
      {reason ? (
        <p className="mt-1 break-words text-[11px] text-amber-200/80">
          Reason from GitHub: <code className="text-amber-100">{reason}</code>
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-semibold text-amber-950 shadow-lg shadow-amber-500/20 transition hover:bg-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
          >
            Add Workflow on GitHub (1-Click)
          </a>
        ) : null}
        <button
          type="button"
          onClick={() => void handleCopy()}
          disabled={!workflowYaml}
          className="inline-flex items-center rounded-lg border border-amber-300/40 bg-amber-300/10 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-300/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {copied ? 'Copied!' : 'Copy YAML'}
        </button>
        <button
          type="button"
          onClick={() => void handleVerify()}
          disabled={verifying || !owner || !repo}
          className="inline-flex items-center rounded-lg border border-amber-300/40 bg-amber-950/30 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-950/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {verifying ? 'Checking workflow…' : "I've Added It — Verify & Deploy"}
        </button>
      </div>

      <div role="status" aria-live="polite" className="mt-2 min-h-[1rem] text-xs">
        {feedback ? (
          <span
            className={
              feedback.kind === 'ok'
                ? 'text-emerald-200'
                : feedback.kind === 'err'
                  ? 'text-rose-200'
                  : 'text-amber-100'
            }
          >
            {feedback.text}
          </span>
        ) : null}
      </div>

      <details className="mt-2 rounded-xl border border-amber-300/30 bg-amber-950/30">
        <summary className="cursor-pointer rounded-xl px-3 py-2 text-xs font-semibold text-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200">
          Preview workflow YAML
        </summary>
        <pre
          id={yamlId}
          className="max-h-80 overflow-auto border-t border-amber-300/20 px-3 py-2.5 text-[11px] leading-relaxed text-amber-50"
        >
          <code>{workflowYaml}</code>
        </pre>
      </details>
    </div>
  );
}
