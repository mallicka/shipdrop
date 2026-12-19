import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  resetAlertCooldown,
  sendAuthErrorAlert,
  sendDeleteNotification,
  sendDeployNotification,
  sendOtpEmail,
  setEmailSender,
  type EmailMessage,
  type EmailSendResult,
} from '../src/lib/email';

interface SentCapture {
  messages: EmailMessage[];
}

let sent: SentCapture;

beforeEach(() => {
  resetAlertCooldown();
  sent = { messages: [] };
  setEmailSender(async (message): Promise<EmailSendResult> => {
    sent.messages.push(message);
    return { data: { id: `mock-${sent.messages.length}` }, error: null };
  });
});

afterEach(() => {
  setEmailSender(null);
  resetAlertCooldown();
});

const baseEnv = {
  RESEND_API_KEY: 're_test_key',
  RESEND_FROM_EMAIL: 'ShipDrop <shipdrop@cliniqx.ai>',
};

describe('sendOtpEmail', () => {
  test('sends a polished HTML and plain-text email containing the OTP', async () => {
    await sendOtpEmail({
      to: 'dev@example.com',
      otp: '123456',
      appUrl: 'https://shipdrop.example.com',
      env: baseEnv,
    });

    expect(sent.messages).toHaveLength(1);
    const message = sent.messages[0];
    expect(message.from).toBe('ShipDrop <shipdrop@cliniqx.ai>');
    expect(message.to).toBe('dev@example.com');
    expect(message.subject).toContain('123456');
    expect(message.html).toContain('123456');
    expect(message.html).toContain('https://shipdrop.example.com');
    expect(message.text).toContain('123456');
  });

  test('throws an actionable error when RESEND_API_KEY is missing', async () => {
    await expect(
      sendOtpEmail({
        to: 'dev@example.com',
        otp: '123456',
        appUrl: 'https://shipdrop.example.com',
        env: { RESEND_FROM_EMAIL: baseEnv.RESEND_FROM_EMAIL },
      })
    ).rejects.toThrow(/RESEND_API_KEY/);
  });

  test('throws a clear error when Resend returns an error', async () => {
    setEmailSender(async () => ({
      data: null,
      error: { message: 'Domain not verified' },
    }));

    await expect(
      sendOtpEmail({
        to: 'dev@example.com',
        otp: '123456',
        appUrl: 'https://shipdrop.example.com',
        env: baseEnv,
      })
    ).rejects.toThrow(/Domain not verified/);
  });
});

describe('sendDeployNotification', () => {
  test('sends deploy details when configured', async () => {
    const result = await sendDeployNotification({
      to: 'dev@example.com',
      slug: 'my-site',
      publicUrl: 'https://cdn.example.com/sites/my-site/',
      fileCount: 4,
      totalBytes: 2048,
      envKeys: ['API_URL', 'DEBUG'],
      deployerEmail: 'dev@example.com',
      timestamp: '2026-12-19T12:00:00.000Z',
      env: baseEnv,
    });

    expect(result.sent).toBe(true);
    expect(sent.messages).toHaveLength(1);
    const message = sent.messages[0];
    expect(message.to).toBe('dev@example.com');
    expect(message.subject).toContain('my-site');
    expect(message.html).toContain('https://cdn.example.com/sites/my-site/');
    expect(message.text).toContain('API_URL');
    expect(message.text).toContain('dev@example.com');
  });

  test('returns a warning instead of throwing when the API key is missing', async () => {
    const result = await sendDeployNotification({
      to: 'dev@example.com',
      slug: 'my-site',
      publicUrl: 'https://example.com/sites/my-site/',
      fileCount: 1,
      totalBytes: 10,
      envKeys: [],
      deployerEmail: 'dev@example.com',
      timestamp: '2026-12-19T12:00:00.000Z',
      env: {},
    });

    expect(result.sent).toBe(false);
    expect(result.warning).toContain('RESEND_API_KEY');
    expect(sent.messages).toHaveLength(0);
  });

  test('returns a warning instead of throwing when the sender fails', async () => {
    setEmailSender(async () => {
      throw new Error('network down');
    });

    const result = await sendDeployNotification({
      to: 'dev@example.com',
      slug: 'my-site',
      publicUrl: 'https://example.com/sites/my-site/',
      fileCount: 1,
      totalBytes: 10,
      envKeys: [],
      deployerEmail: 'dev@example.com',
      timestamp: '2026-12-19T12:00:00.000Z',
      env: baseEnv,
    });

    expect(result.sent).toBe(false);
    expect(result.warning).toContain('network down');
  });
});

describe('sendDeleteNotification', () => {
  test('sends delete details when configured', async () => {
    const result = await sendDeleteNotification({
      to: 'dev@example.com',
      slug: 'my-site',
      deletedCount: 3,
      actorEmail: 'dev@example.com',
      timestamp: '2026-12-19T12:00:00.000Z',
      env: baseEnv,
    });

    expect(result.sent).toBe(true);
    const message = sent.messages[0];
    expect(message.subject).toContain('my-site');
    expect(message.text).toContain('3');
  });

  test('returns a warning instead of throwing on failure', async () => {
    setEmailSender(async () => ({
      data: null,
      error: { message: 'rate limited' },
    }));

    const result = await sendDeleteNotification({
      to: 'dev@example.com',
      slug: 'my-site',
      deletedCount: 0,
      actorEmail: 'dev@example.com',
      timestamp: '2026-12-19T12:00:00.000Z',
      env: baseEnv,
    });

    expect(result.sent).toBe(false);
    expect(result.warning).toContain('rate limited');
  });
});

describe('sendAuthErrorAlert', () => {
  test('sends alerts and never throws when unconfigured', async () => {
    const ok = await sendAuthErrorAlert({
      to: 'admin@example.com',
      kind: 'malformed_allowed_emails',
      summary: 'ALLOWED_EMAILS is invalid',
      details: ['Token 2 is empty'],
      timestamp: '2026-12-19T12:00:00.000Z',
      env: baseEnv,
    });
    expect(ok.sent).toBe(true);
    expect(sent.messages[0].to).toBe('admin@example.com');
    expect(sent.messages[0].html).toContain('ALLOWED_EMAILS');

    const missing = await sendAuthErrorAlert({
      to: 'admin@example.com',
      kind: 'unauthorized_access',
      summary: 'Blocked attempt',
      details: [],
      timestamp: '2026-12-19T12:10:00.000Z',
      env: {},
    });
    expect(missing.sent).toBe(false);
    expect(missing.warning).toBeTruthy();
  });

  test('deduplicates the same error within the 5-minute cooldown', async () => {
    const first = await sendAuthErrorAlert({
      to: 'admin@example.com',
      kind: 'unauthorized_access',
      summary: 'Blocked attempt',
      details: ['email not allowed'],
      attemptedEmail: 'intruder@example.com',
      timestamp: '2026-12-19T12:00:00.000Z',
      env: baseEnv,
    });
    const second = await sendAuthErrorAlert({
      to: 'admin@example.com',
      kind: 'unauthorized_access',
      summary: 'Blocked attempt',
      details: ['email not allowed'],
      attemptedEmail: 'intruder@example.com',
      timestamp: '2026-12-19T12:01:00.000Z',
      env: baseEnv,
    });

    expect(first.sent).toBe(true);
    expect(second.sent).toBe(false);
    expect(sent.messages).toHaveLength(1);
  });
});
