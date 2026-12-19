import { Resend } from 'resend';
import { DEFAULT_RESEND_FROM_EMAIL, type RuntimeEnv } from './env.js';

export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailSendResult {
  data?: { id?: string } | null;
  error?: { message?: string; name?: string } | null;
}

export type EmailSender = (message: EmailMessage) => Promise<EmailSendResult>;

export interface EmailOutcome {
  sent: boolean;
  warning?: string;
}

export interface SendOtpEmailInput {
  to: string;
  otp: string;
  appUrl: string;
  env: RuntimeEnv;
}

export interface SendDeployNotificationInput {
  to: string;
  slug: string;
  publicUrl: string;
  fileCount: number;
  totalBytes: number;
  envKeys: string[];
  deployerEmail: string;
  timestamp: string;
  env: RuntimeEnv;
}

export interface SendDeleteNotificationInput {
  to: string;
  slug: string;
  deletedCount: number;
  actorEmail: string;
  timestamp: string;
  env: RuntimeEnv;
}

export interface SendRenameNotificationInput {
  to: string;
  oldSlug: string;
  newSlug: string;
  publicUrl: string;
  movedCount: number;
  actorEmail: string;
  timestamp: string;
  env: RuntimeEnv;
}

export interface SendAuthErrorAlertInput {
  to?: string;
  kind: string;
  summary: string;
  details: string[];
  attemptedEmail?: string;
  timestamp: string;
  env: RuntimeEnv;
}

const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const alertCooldown = new Map<string, number>();

let injectedSender: EmailSender | null = null;

/** Inject a mock email sender in tests. Pass null to restore the Resend client. */
export function setEmailSender(sender: EmailSender | null): void {
  injectedSender = sender;
}

/** Reset the in-process auth alert dedupe cooldown (for tests). */
export function resetAlertCooldown(): void {
  alertCooldown.clear();
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fromAddress(env: RuntimeEnv): string {
  return env.RESEND_FROM_EMAIL?.trim() || DEFAULT_RESEND_FROM_EMAIL;
}

function errorMessageFrom(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function renderLayout(title: string, bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:#080c12;color:#e8eef6;font-family:Inter,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#080c12;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#101722;border:1px solid #1e2a3a;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="padding:22px 26px;border-bottom:1px solid #1e2a3a;background:linear-gradient(135deg,#101722,#0d141d);">
              <span style="display:inline-block;width:34px;height:34px;line-height:34px;text-align:center;border-radius:9px;background:linear-gradient(135deg,#4c8dff,#22d3ee);color:#06101c;font-weight:800;font-size:18px;vertical-align:middle;">&uarr;</span>
              <span style="font-size:18px;font-weight:800;letter-spacing:-0.01em;margin-left:10px;vertical-align:middle;color:#e8eef6;">Ship<span style="color:#22d3ee;">Drop</span></span>
            </td>
          </tr>
          <tr>
            <td style="padding:26px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 26px;border-top:1px solid #1e2a3a;color:#8a9bb0;font-size:12px;">
              ShipDrop &middot; stateless static site publishing
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function deliver(
  message: EmailMessage,
  apiKey: string
): Promise<EmailOutcome & { id?: string }> {
  if (injectedSender) {
    const result = await injectedSender(message);
    if (result?.error) {
      return {
        sent: false,
        warning: `Resend error: ${result.error.message || 'unknown error'}`,
      };
    }
    return { sent: true, id: result?.data?.id };
  }

  const resend = new Resend(apiKey);
  const result = await resend.emails.send({
    from: message.from,
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.text,
  });
  if (result.error) {
    const errorObj = result.error as { message?: unknown };
    const messageText =
      typeof errorObj.message === 'string' && errorObj.message
        ? errorObj.message
        : 'Resend rejected the email';
    return { sent: false, warning: `Resend error: ${messageText}` };
  }
  const data = result.data as { id?: unknown } | null | undefined;
  return { sent: true, id: typeof data?.id === 'string' ? data.id : undefined };
}

export async function sendOtpEmail({
  to,
  otp,
  appUrl,
  env,
}: SendOtpEmailInput): Promise<{ sent: true; id?: string }> {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'RESEND_API_KEY is not configured. Set RESEND_API_KEY in your environment to send ShipDrop verification codes.'
    );
  }
  const from = fromAddress(env);
  const safeOtp = escapeHtml(otp);
  const safeUrl = escapeHtml(appUrl);
  const subject = `ShipDrop verification code: ${otp}`;
  const html = renderLayout(
    'ShipDrop verification code',
    `<h1 style="margin:0 0 10px;font-size:21px;line-height:1.25;color:#e8eef6;">Your sign-in code</h1>
     <p style="margin:0 0 18px;color:#8a9bb0;font-size:14px;line-height:1.55;">Enter this 6-digit code to sign in to ShipDrop. It expires in 10 minutes.</p>
     <div style="margin:0 0 18px;padding:18px 20px;border:1px solid rgba(34,211,238,0.3);border-radius:12px;background:#0a111a;text-align:center;">
       <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:32px;line-height:1.1;font-weight:700;letter-spacing:0.32em;color:#67e8f9;">${safeOtp}</div>
     </div>
     <p style="margin:0 0 8px;color:#8a9bb0;font-size:13px;line-height:1.55;">If you did not request this code, you can ignore this email.</p>
     <p style="margin:0;color:#8a9bb0;font-size:12px;word-break:break-all;">ShipDrop: <a href="${safeUrl}" style="color:#8fb3d9;">${safeUrl}</a></p>`
  );
  const text = `ShipDrop verification code
Your sign-in code is ${otp}. It expires in 10 minutes.
If you did not request this code, you can ignore this email.
${appUrl}`;

  try {
    const outcome = await deliver({ from, to, subject, html, text }, apiKey);
    if (!outcome.sent) {
      throw new Error(
        outcome.warning ||
          'Resend rejected the verification email. Check RESEND_API_KEY and RESEND_FROM_EMAIL.'
      );
    }
    return { sent: true, id: outcome.id };
  } catch (error) {
    const message = errorMessageFrom(error);
    if (/^Failed to send|^Resend|^RESEND_API_KEY/.test(message)) {
      throw error instanceof Error ? error : new Error(message);
    }
    throw new Error(
      `Failed to send verification code email via Resend: ${message}. Verify RESEND_API_KEY and RESEND_FROM_EMAIL.`
    );
  }
}

function recipientOrDefault(to: string | undefined, env: RuntimeEnv): string {
  return String(to ?? '').trim() || env.RESEND_ALERT_EMAIL?.trim() || '';
}

export async function sendDeployNotification({
  to,
  slug,
  publicUrl,
  fileCount,
  totalBytes,
  envKeys,
  deployerEmail,
  timestamp,
  env,
}: SendDeployNotificationInput): Promise<EmailOutcome> {
  const recipient = recipientOrDefault(to, env);
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!recipient) {
    return { sent: false, warning: 'No recipient email is known; deploy notification skipped.' };
  }
  if (!apiKey) {
    return {
      sent: false,
      warning: 'RESEND_API_KEY is not configured; deploy notification skipped.',
    };
  }

  const safeSlug = escapeHtml(slug);
  const safeUrl = escapeHtml(publicUrl);
  const safeDeployer = escapeHtml(deployerEmail);
  const safeTimestamp = escapeHtml(timestamp);
  const keys = envKeys.length ? envKeys.join(', ') : 'none';
  const safeKeys = escapeHtml(keys);
  const size = formatBytes(totalBytes);
  const subject = `ShipDrop: ${slug} deployed`;
  const html = renderLayout(
    `Deploy notification: ${slug}`,
    `<h1 style="margin:0 0 10px;font-size:21px;line-height:1.25;color:#e8eef6;">Site deployed</h1>
     <p style="margin:0 0 18px;color:#8a9bb0;font-size:14px;line-height:1.55;">A new static site was published to your bucket.</p>
     <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #1e2a3a;border-radius:12px;background:#0a111a;padding:6px 0;">
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Slug</td><td style="padding:10px 16px;color:#cfe2ff;font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace;">${safeSlug}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Public URL</td><td style="padding:10px 16px;color:#67e8f9;font-size:13px;word-break:break-all;"><a href="${safeUrl}" style="color:#67e8f9;">${safeUrl}</a></td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Files</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${escapeHtml(fileCount)} files &middot; ${escapeHtml(size)}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">ENV keys</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeKeys}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Deployed by</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeDeployer}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Time</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeTimestamp}</td></tr>
     </table>`
  );
  const text = `ShipDrop deploy notification
Slug: ${slug}
Public URL: ${publicUrl}
Files: ${fileCount} (${size})
ENV keys: ${keys}
Deployed by: ${deployerEmail}
Time: ${timestamp}`;

  try {
    const outcome = await deliver(
      { from: fromAddress(env), to: recipient, subject, html, text },
      apiKey
    );
    return outcome.sent ? { sent: true } : { sent: false, warning: outcome.warning };
  } catch (error) {
    return {
      sent: false,
      warning: `Deploy notification failed: ${errorMessageFrom(error)}`,
    };
  }
}

export async function sendDeleteNotification({
  to,
  slug,
  deletedCount,
  actorEmail,
  timestamp,
  env,
}: SendDeleteNotificationInput): Promise<EmailOutcome> {
  const recipient = recipientOrDefault(to, env);
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!recipient) {
    return { sent: false, warning: 'No recipient email is known; delete notification skipped.' };
  }
  if (!apiKey) {
    return {
      sent: false,
      warning: 'RESEND_API_KEY is not configured; delete notification skipped.',
    };
  }

  const safeSlug = escapeHtml(slug);
  const safeActor = escapeHtml(actorEmail);
  const safeTimestamp = escapeHtml(timestamp);
  const subject = `ShipDrop: ${slug} deleted`;
  const html = renderLayout(
    `Delete notification: ${slug}`,
    `<h1 style="margin:0 0 10px;font-size:21px;line-height:1.25;color:#e8eef6;">Site deleted</h1>
     <p style="margin:0 0 18px;color:#8a9bb0;font-size:14px;line-height:1.55;">A deployed site and its files were removed from your bucket.</p>
     <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #1e2a3a;border-radius:12px;background:#0a111a;padding:6px 0;">
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Slug</td><td style="padding:10px 16px;color:#cfe2ff;font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace;">${safeSlug}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Objects deleted</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${escapeHtml(deletedCount)}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Deleted by</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeActor}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Time</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeTimestamp}</td></tr>
     </table>`
  );
  const text = `ShipDrop delete notification
Slug: ${slug}
Objects deleted: ${deletedCount}
Deleted by: ${actorEmail}
Time: ${timestamp}`;

  try {
    const outcome = await deliver(
      { from: fromAddress(env), to: recipient, subject, html, text },
      apiKey
    );
    return outcome.sent ? { sent: true } : { sent: false, warning: outcome.warning };
  } catch (error) {
    return {
      sent: false,
      warning: `Delete notification failed: ${errorMessageFrom(error)}`,
    };
  }
}

export async function sendRenameNotification({
  to,
  oldSlug,
  newSlug,
  publicUrl,
  movedCount,
  actorEmail,
  timestamp,
  env,
}: SendRenameNotificationInput): Promise<EmailOutcome> {
  const recipient = recipientOrDefault(to, env);
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!recipient) {
    return { sent: false, warning: 'No recipient email is known; rename notification skipped.' };
  }
  if (!apiKey) {
    return {
      sent: false,
      warning: 'RESEND_API_KEY is not configured; rename notification skipped.',
    };
  }

  const safeOldSlug = escapeHtml(oldSlug);
  const safeNewSlug = escapeHtml(newSlug);
  const safeUrl = escapeHtml(publicUrl);
  const safeActor = escapeHtml(actorEmail);
  const safeTimestamp = escapeHtml(timestamp);
  const subject = `ShipDrop: ${oldSlug} renamed to ${newSlug}`;
  const html = renderLayout(
    `Rename notification: ${oldSlug} -> ${newSlug}`,
    `<h1 style="margin:0 0 10px;font-size:21px;line-height:1.25;color:#e8eef6;">Site renamed</h1>
     <p style="margin:0 0 18px;color:#8a9bb0;font-size:14px;line-height:1.55;">A deployed static site was renamed in your bucket.</p>
     <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #1e2a3a;border-radius:12px;background:#0a111a;padding:6px 0;">
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Old slug</td><td style="padding:10px 16px;color:#cfe2ff;font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace;">${safeOldSlug}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">New slug</td><td style="padding:10px 16px;color:#cfe2ff;font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace;">${safeNewSlug}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Public URL</td><td style="padding:10px 16px;color:#67e8f9;font-size:13px;word-break:break-all;"><a href="${safeUrl}" style="color:#67e8f9;">${safeUrl}</a></td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Objects moved</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${escapeHtml(movedCount)}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Renamed by</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeActor}</td></tr>
       <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Time</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeTimestamp}</td></tr>
     </table>`
  );
  const text = `ShipDrop rename notification\nOld slug: ${oldSlug}\nNew slug: ${newSlug}\nPublic URL: ${publicUrl}\nObjects moved: ${movedCount}\nRenamed by: ${actorEmail}\nTime: ${timestamp}`;

  try {
    const outcome = await deliver(
      { from: fromAddress(env), to: recipient, subject, html, text },
      apiKey
    );
    return outcome.sent ? { sent: true } : { sent: false, warning: outcome.warning };
  } catch (error) {
    return {
      sent: false,
      warning: `Rename notification failed: ${errorMessageFrom(error)}`,
    };
  }
}

function hashAlertKey(kind: string, summary: string, details: string[], attemptedEmail?: string): string {
  const input = `${kind}|${summary}|${attemptedEmail ?? ''}|${details.join('|')}`;
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export async function sendAuthErrorAlert({
  to,
  kind,
  summary,
  details,
  attemptedEmail,
  timestamp,
  env,
}: SendAuthErrorAlertInput): Promise<EmailOutcome> {
  try {
    const recipient = recipientOrDefault(to, env);
    const apiKey = env.RESEND_API_KEY?.trim();
    if (!recipient) {
      return {
        sent: false,
        warning: 'No alert recipient is configured; auth alert email skipped.',
      };
    }
    if (!apiKey) {
      return {
        sent: false,
        warning: 'RESEND_API_KEY is not configured; auth alert email skipped.',
      };
    }

    const key = hashAlertKey(kind, summary, details, attemptedEmail);
    const now = Date.now();
    const last = alertCooldown.get(key);
    if (last !== undefined && now - last < ALERT_COOLDOWN_MS) {
      return {
        sent: false,
        warning: 'Duplicate auth alert suppressed by the 5-minute cooldown.',
      };
    }
    alertCooldown.set(key, now);

    const safeKind = escapeHtml(kind);
    const safeSummary = escapeHtml(summary);
    const safeAttempted = attemptedEmail ? escapeHtml(attemptedEmail) : 'n/a';
    const safeTimestamp = escapeHtml(timestamp);
    const detailList = details.length
      ? details
          .map(
            (d) =>
              `<li style="margin:0 0 6px;color:#fecaca;font-size:13px;line-height:1.5;">${escapeHtml(d)}</li>`
          )
          .join('')
      : '<li style="color:#8a9bb0;font-size:13px;">No extra details.</li>';
    const subject = `ShipDrop auth alert: ${kind}`;
    const html = renderLayout(
      `ShipDrop auth alert: ${kind}`,
      `<h1 style="margin:0 0 10px;font-size:21px;line-height:1.25;color:#fecaca;">Authentication alert</h1>
       <p style="margin:0 0 16px;color:#e8eef6;font-size:14px;line-height:1.55;"><strong>${safeSummary}</strong></p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #1e2a3a;border-radius:12px;background:#0a111a;margin-bottom:16px;">
         <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Kind</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace;">${safeKind}</td></tr>
         <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Attempted email</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeAttempted}</td></tr>
         <tr><td style="padding:10px 16px;color:#8a9bb0;font-size:12px;">Time</td><td style="padding:10px 16px;color:#e8eef6;font-size:13px;">${safeTimestamp}</td></tr>
       </table>
       <ul style="margin:0;padding-left:20px;">${detailList}</ul>`
    );
    const text = `ShipDrop authentication alert
Kind: ${kind}
Summary: ${summary}
Attempted email: ${attemptedEmail || 'n/a'}
Time: ${timestamp}
Details:
${details.length ? details.map((d) => `- ${d}`).join('\n') : '- No extra details.'}`;

    const outcome = await deliver(
      { from: fromAddress(env), to: recipient, subject, html, text },
      apiKey
    );
    return outcome.sent ? { sent: true } : { sent: false, warning: outcome.warning };
  } catch (error) {
    return {
      sent: false,
      warning: `Auth alert failed: ${errorMessageFrom(error)}`,
    };
  }
}
