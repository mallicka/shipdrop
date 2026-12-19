import { describe, expect, test } from 'bun:test';
import {
  EXPECTED_ALLOWED_EMAILS_FORMAT,
  isEmailAllowed,
  parseAllowedEmails,
} from '../src/lib/allowed-emails';

describe('parseAllowedEmails — open mode', () => {
  test('treats unset, empty and whitespace-only values as open', () => {
    for (const raw of [undefined, '', '   ', '\t  ']) {
      const parsed = parseAllowedEmails(raw);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.mode).toBe('open');
        expect(parsed.emails).toEqual([]);
        expect(parsed.raw).toBe(raw ?? '');
      }
    }
  });

  test('isEmailAllowed always allows in open mode', () => {
    const parsed = parseAllowedEmails('');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(isEmailAllowed('anyone@example.com', parsed)).toBe(true);
    }
  });
});

describe('parseAllowedEmails — valid restricted lists', () => {
  test('parses a single email and trims surrounding horizontal whitespace', () => {
    const parsed = parseAllowedEmails('  Alice@Example.com  ');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.mode).toBe('restricted');
      expect(parsed.emails).toEqual(['alice@example.com']);
      expect(parsed.raw).toBe('  Alice@Example.com  ');
    }
  });

  test('parses multiple emails, lowercases and deduplicates while keeping order', () => {
    const parsed = parseAllowedEmails(
      'Bob@Example.com, alice@example.com , bob@example.com'
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.mode).toBe('restricted');
      expect(parsed.emails).toEqual(['bob@example.com', 'alice@example.com']);
    }
  });

  test('matches emails case-insensitively in restricted mode', () => {
    const parsed = parseAllowedEmails('alice@example.com');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(isEmailAllowed('ALICE@Example.com', parsed)).toBe(true);
      expect(isEmailAllowed('bob@example.com', parsed)).toBe(false);
    }
  });
});

describe('parseAllowedEmails — invalid lists', () => {
  test('rejects a leading comma with its 1-based position', () => {
    const parsed = parseAllowedEmails(',a@b.com');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.mode).toBe('invalid');
      expect(parsed.invalidTokens[0]?.index).toBe(1);
      expect(parsed.invalidTokens[0]?.reason.toLowerCase()).toContain('empty');
      expect(parsed.validEmailsFound).toContain('a@b.com');
      expect(parsed.expectedFormat).toBe(EXPECTED_ALLOWED_EMAILS_FORMAT);
    }
  });

  test('rejects a trailing comma with its 1-based position', () => {
    const parsed = parseAllowedEmails('a@b.com,');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.invalidTokens.some((t) => t.index === 2)).toBe(true);
    }
  });

  test('rejects consecutive commas with the offending position', () => {
    const parsed = parseAllowedEmails('a@b.com,,c@d.com');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.invalidTokens.some((t) => t.index === 2)).toBe(true);
      expect(parsed.validEmailsFound).toEqual(['a@b.com', 'c@d.com']);
    }
  });

  test('detects semicolons as a separator mistake', () => {
    const parsed = parseAllowedEmails('a@b.com; c@d.com');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.toLowerCase()).toContain('semicolon');
      expect(parsed.details.join(' ').toLowerCase()).toContain('comma');
    }
  });

  test('detects newlines as a separator mistake', () => {
    const parsed = parseAllowedEmails('a@b.com\nc@d.com');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.toLowerCase()).toContain('newline');
    }
  });

  test('detects pipes as a separator mistake', () => {
    const parsed = parseAllowedEmails('a@b.com|c@d.com');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.toLowerCase()).toContain('pipe');
    }
  });

  test('detects whitespace-separated emails without commas', () => {
    const parsed = parseAllowedEmails('a@b.com c@d.com');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.details.join(' ').toLowerCase()).toContain('comma');
    }
  });

  test('rejects invalid syntax and missing TLD tokens', () => {
    const syntax = parseAllowedEmails('not-an-email');
    expect(syntax.ok).toBe(false);
    if (!syntax.ok) {
      expect(syntax.invalidTokens[0]?.index).toBe(1);
      expect(syntax.invalidTokens[0]?.value).toBe('not-an-email');
      expect(syntax.error).toBeTruthy();
      expect(syntax.expectedFormat).toBe('alice@example.com, bob@example.com');
    }

    const noTld = parseAllowedEmails('a@b');
    expect(noTld.ok).toBe(false);
    if (!noTld.ok) {
      expect(noTld.invalidTokens[0]?.value).toBe('a@b');
    }
  });

  test('rejects internal whitespace inside an email token', () => {
    const parsed = parseAllowedEmails(' a b@c.com ');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.invalidTokens[0]?.reason.toLowerCase()).toContain('space');
    }
  });
});
