export interface SecretsResult {
  ok: boolean;
  synced: string[];
  failed: Array<{ name: string; reason: string }>;
  needsManualSecrets?: boolean;
  reason?: string;
  githubSecretsUrl?: string;
  requiredSecretNames?: string[];
}

interface SecretsSyncBannerProps {
  secretsResult?: SecretsResult | null;
  className?: string;
}

const REQUIRED_S3_SECRETS = [
  'SHIPDROP_S3_ENDPOINT',
  'SHIPDROP_S3_BUCKET',
  'SHIPDROP_S3_REGION',
  'SHIPDROP_S3_ACCESS_KEY_ID',
  'SHIPDROP_S3_SECRET_ACCESS_KEY',
];

/**
 * Shows only secret names and never secret values.
 */
export function SecretsSyncBanner({ secretsResult, className = '' }: SecretsSyncBannerProps) {
  if (!secretsResult) return null;
  const synced = Array.isArray(secretsResult.synced) ? secretsResult.synced : [];
  const requiredNames =
    Array.isArray(secretsResult.requiredSecretNames) &&
    secretsResult.requiredSecretNames.length > 0
      ? secretsResult.requiredSecretNames
      : REQUIRED_S3_SECRETS;
  const failed = Array.isArray(secretsResult.failed) ? secretsResult.failed : [];
  if (synced.length === 0 && !secretsResult.needsManualSecrets && failed.length === 0) {
    return null;
  }

  return (
    <div className={`space-y-2 ${className}`}>
      {synced.length > 0 ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100"
        >
          <span className="font-semibold">
            Synced {synced.length} GitHub Actions secret{synced.length === 1 ? '' : 's'}:
          </span>{' '}
          <span className="break-words font-mono text-[11px] text-emerald-200">
            {synced.join(', ')}
          </span>
        </div>
      ) : null}

      {secretsResult.needsManualSecrets ? (
        <div
          role="status"
          className="rounded-xl border border-amber-400/40 bg-amber-400/10 p-3 text-xs text-amber-50"
        >
          <div className="font-semibold text-amber-100">
            Add the 5 S3 secrets on GitHub manually
          </div>
          <p className="mt-1 leading-relaxed text-amber-100/90">
            GitHub blocked automatic secret syncing. This needs{' '}
            <span className="font-semibold text-amber-100">Secrets: Read &amp; write</span>{' '}
            permission, or you can add the secrets by hand in the repository settings.
          </p>
          {secretsResult.reason ? (
            <p className="mt-1 break-words text-[11px] text-amber-200/80">
              Reason from GitHub: <code className="text-amber-100">{secretsResult.reason}</code>
            </p>
          ) : null}
          <ul className="mt-2 list-disc space-y-0.5 pl-5 font-mono text-[11px] text-amber-100">
            {requiredNames.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
          {secretsResult.githubSecretsUrl ? (
            <div className="mt-2.5">
              <a
                href={secretsResult.githubSecretsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-amber-950 transition hover:bg-amber-300"
              >
                Open GitHub Actions Secrets ↗
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
