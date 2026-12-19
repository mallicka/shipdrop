export const EXPECTED_ALLOWED_EMAILS_FORMAT = 'alice@example.com, bob@example.com';

export interface InvalidAllowedEmailToken {
  index: number;
  value: string;
  reason: string;
}

export interface ParsedAllowedEmailsValid {
  ok: true;
  mode: 'open' | 'restricted';
  emails: string[];
  raw: string;
}

export interface ParsedAllowedEmailsInvalid {
  ok: false;
  mode: 'invalid';
  error: string;
  details: string[];
  invalidTokens: InvalidAllowedEmailToken[];
  validEmailsFound: string[];
  expectedFormat: string;
}

export type ParsedAllowedEmails = ParsedAllowedEmailsValid | ParsedAllowedEmailsInvalid;

export type EmailValidation =
  | { ok: true; value: string }
  | { ok: false; reason: string };

const EMAIL_SOURCE =
  "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,}";
const EMAIL_RE = new RegExp(`^${EMAIL_SOURCE}$`);
const EMAIL_LIST_RE = new RegExp(
  `^[ \\t]*${EMAIL_SOURCE}(?:[ \\t]*,[ \\t]*${EMAIL_SOURCE})*[ \\t]*$`
);

export function validateEmail(input: string): EmailValidation {
  const email = String(input ?? '').trim();
  if (!email) return { ok: false, reason: 'Email address is empty.' };
  if (/\s/.test(email)) {
    return {
      ok: false,
      reason: 'Email must not contain spaces. Use commas to separate multiple emails.',
    };
  }
  if (email.length > 254) {
    return { ok: false, reason: 'Email address must be 254 characters or fewer.' };
  }
  const atParts = email.split('@');
  if (atParts.length !== 2) {
    return {
      ok: false,
      reason:
        atParts.length < 2
          ? 'Email is missing the @ symbol.'
          : 'Email must contain exactly one @ symbol.',
    };
  }
  const [local, domain] = atParts;
  if (local.length > 64) {
    return { ok: false, reason: 'Email local part must be 64 characters or fewer.' };
  }
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return {
      ok: false,
      reason: 'Email local part must not start or end with a dot or contain consecutive dots.',
    };
  }
  if (!domain.includes('.')) {
    return {
      ok: false,
      reason: 'Email domain must include a dot and a TLD of at least 2 letters (for example, .com).',
    };
  }
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  if (!/^[A-Za-z]{2,}$/.test(tld)) {
    return {
      ok: false,
      reason: 'Email TLD must be at least 2 alphabetic characters (for example, .com or .ai).',
    };
  }
  if (!EMAIL_RE.test(email)) {
    return {
      ok: false,
      reason: 'Email address has invalid characters or an invalid domain label.',
    };
  }
  return { ok: true, value: email };
}

function extractValidEmails(raw: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const candidates = raw.match(/[^\s,;|]+@[^\s,;|]+/g) ?? [];
  for (const candidate of candidates) {
    const cleaned = candidate.replace(/[.,;:]+$/g, '');
    const validation = validateEmail(cleaned);
    if (!validation.ok) continue;
    const lower = validation.value.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      found.push(lower);
    }
  }
  return found;
}

function invalidResult(
  raw: string,
  error: string,
  details: string[],
  invalidTokens: InvalidAllowedEmailToken[],
  validEmailsFound: string[]
): ParsedAllowedEmailsInvalid {
  return {
    ok: false,
    mode: 'invalid',
    error,
    details,
    invalidTokens,
    validEmailsFound,
    expectedFormat: EXPECTED_ALLOWED_EMAILS_FORMAT,
  };
}

function detectSeparatorMistake(
  raw: string
): { kind: 'semicolon' | 'newline' | 'pipe' | 'whitespace'; error: string; detail: string } | null {
  if (raw.includes(';')) {
    return {
      kind: 'semicolon',
      error:
        'ALLOWED_EMAILS contains semicolons (;). Use commas to separate emails, for example: alice@example.com, bob@example.com.',
      detail:
        'Semicolons are not valid separators. Use a comma between emails, for example: alice@example.com, bob@example.com.',
    };
  }
  if (/[\r\n]/.test(raw)) {
    return {
      kind: 'newline',
      error:
        'ALLOWED_EMAILS contains a newline. Put all emails on one line separated by commas.',
      detail:
        'Newlines are not valid separators. Use a comma between emails on one line.',
    };
  }
  if (raw.includes('|')) {
    return {
      kind: 'pipe',
      error:
        'ALLOWED_EMAILS contains a pipe (|). Use commas to separate emails instead.',
      detail: 'Pipes are not valid separators. Use a comma between emails.',
    };
  }
  for (const segment of raw.split(',')) {
    const chunks = segment.trim().split(/\s+/).filter(Boolean);
    const emailChunks = chunks.filter((chunk) => chunk.includes('@'));
    if (emailChunks.length >= 2) {
      return {
        kind: 'whitespace',
        error:
          'ALLOWED_EMAILS contains whitespace-separated emails without commas. Separate emails with commas, for example: alice@example.com, bob@example.com.',
        detail:
          'Whitespace-separated emails were found. Put a comma between each email.',
      };
    }
  }
  return null;
}

export function parseAllowedEmails(rawInput?: string | null): ParsedAllowedEmails {
  const raw = rawInput === undefined || rawInput === null ? '' : String(rawInput);
  if (raw.trim() === '') {
    return { ok: true, mode: 'open', emails: [], raw };
  }

  const validEmailsFound = extractValidEmails(raw);
  const mistake = detectSeparatorMistake(raw);
  if (mistake) {
    const tokens: InvalidAllowedEmailToken[] = [];
    raw.split(',').forEach((segment, i) => {
      const trimmed = segment.trim();
      tokens.push({
        index: i + 1,
        value: trimmed,
        reason: mistake.detail,
      });
    });
    return invalidResult(
      raw,
      mistake.error,
      [
        mistake.detail,
        `Expected format: ${EXPECTED_ALLOWED_EMAILS_FORMAT}`,
      ],
      tokens,
      validEmailsFound
    );
  }

  const details: string[] = [];
  const invalidTokens: InvalidAllowedEmailToken[] = [];
  const validEmails: string[] = [];
  const seen = new Set<string>();

  const segments = raw.split(',');
  segments.forEach((segment, i) => {
    const index = i + 1;
    const trimmed = segment.trim();
    if (trimmed === '') {
      const reason =
        'Empty email entry. Check for a leading, trailing, or consecutive comma.';
      invalidTokens.push({ index, value: trimmed, reason });
      details.push(`Token ${index}: ${reason}`);
      return;
    }
    const validation = validateEmail(trimmed);
    if (!validation.ok) {
      invalidTokens.push({ index, value: trimmed, reason: validation.reason });
      details.push(`Token ${index} ("${trimmed}"): ${validation.reason}`);
      return;
    }
    const lower = validation.value.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      validEmails.push(lower);
    }
  });

  if (invalidTokens.length === 0 && !EMAIL_LIST_RE.test(raw)) {
    const reason =
      'The full ALLOWED_EMAILS value does not match the strict comma-separated email format.';
    invalidTokens.push({ index: 1, value: raw, reason });
    details.push(reason);
  }

  if (invalidTokens.length > 0) {
    const error =
      `ALLOWED_EMAILS is invalid at ${invalidTokens.length} token(s). ` +
      `Use comma-separated emails like ${EXPECTED_ALLOWED_EMAILS_FORMAT}.`;
    details.push(`Expected format: ${EXPECTED_ALLOWED_EMAILS_FORMAT}`);
    return invalidResult(raw, error, details, invalidTokens, validEmailsFound);
  }

  return { ok: true, mode: 'restricted', emails: validEmails, raw };
}

export function isEmailAllowed(
  email: string,
  parsed: ParsedAllowedEmails | ParsedAllowedEmailsValid
): boolean {
  if (!parsed || !parsed.ok) return false;
  if (parsed.mode === 'open') return true;
  const normalized = String(email ?? '').trim().toLowerCase();
  return parsed.emails.includes(normalized);
}
