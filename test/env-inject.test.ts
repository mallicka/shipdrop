import { describe, expect, test } from 'bun:test';
import {
  buildEnvScript,
  escapeJsonForScript,
  generateEnvJs,
  injectEnvIntoHtml,
} from '../src/lib/env-inject';

describe('escapeJsonForScript', () => {
  test('escapes characters that can break out of a script tag', () => {
    const escaped = escapeJsonForScript({
      html: '</script><script>alert(1)</script>',
      amp: 'a&b',
      angle: '<>',
      lineSep: '\u2028\u2029',
    });
    expect(escaped).not.toContain('</script>');
    expect(escaped).not.toContain('<');
    expect(escaped).not.toContain('>');
    expect(escaped).not.toContain('&');
    expect(escaped).not.toContain('\u2028');
    expect(escaped).not.toContain('\u2029');
    expect(escaped).toContain('\\u003c/script\\u003e');
    expect(escaped).toContain('\\u0026');
    expect(escaped).toContain('\\u2028');
    expect(escaped).toContain('\\u2029');
  });
});

describe('buildEnvScript', () => {
  test('uses Object.assign to merge into window.__ENV__', () => {
    const script = buildEnvScript({ API_URL: 'https://api.example.com' });
    expect(script.startsWith('<script>window.__ENV__ = Object.assign(window.__ENV__ || {}, ')).toBe(true);
    expect(script.endsWith(');</script>')).toBe(true);
    expect(script).toContain('"API_URL":"https://api.example.com"');
  });
});

describe('injectEnvIntoHtml', () => {
  test('injects before closing head tag', () => {
    const html = '<!DOCTYPE html><html><head><title>App</title></head><body><h1>Hi</h1></body></html>';
    const out = injectEnvIntoHtml(html, { FOO: 'bar' });
    const headIndex = out.indexOf('</head>');
    const scriptIndex = out.indexOf('window.__ENV__');
    expect(scriptIndex).toBeGreaterThan(-1);
    expect(scriptIndex).toBeLessThan(headIndex);
    expect(out).toContain('<title>App</title>');
    expect(out).toContain('<h1>Hi</h1>');
    expect(out).toContain('Object.assign(window.__ENV__ || {}, {"FOO":"bar"})');
  });

  test('handles uppercase HEAD closing tag', () => {
    const html = '<html><HEAD><meta charset="utf-8"></HEAD><body></body></html>';
    const out = injectEnvIntoHtml(html, { A: '1' });
    expect(out.indexOf('window.__ENV__')).toBeLessThan(out.indexOf('</HEAD>'));
  });

  test('prepends the script when there is no closing head tag', () => {
    const html = '<div>fragment</div>';
    const out = injectEnvIntoHtml(html, { A: '1' });
    expect(out.startsWith('<script>window.__ENV__ = Object.assign(window.__ENV__ || {}, {"A":"1"});</script><div>fragment</div>')).toBe(true);
  });

  test('prevents script tag breakout in HTML injection', () => {
    const html = '<html><head></head><body>safe</body></html>';
    const payload = '</script><script>alert("xss")</script>';
    const out = injectEnvIntoHtml(html, { EVIL: payload });
    expect(out).not.toContain('</script><script>alert');
    expect(out).toContain('\\u003c/script\\u003e');
    // Only the real closing tags of the injected script and head should contain </script>.
    const closes = out.match(/<\/script>/g) || [];
    expect(closes.length).toBe(1);
  });

  test('handles empty env object', () => {
    const out = injectEnvIntoHtml('<head></head>', {});
    expect(out).toContain('Object.assign(window.__ENV__ || {}, {})');
  });
});

describe('generateEnvJs', () => {
  test('generates valid assignment with merged env', () => {
    const js = generateEnvJs({ API_URL: 'https://api.example.com', DEBUG: 'true' });
    expect(js.startsWith('window.__ENV__ = Object.assign(window.__ENV__ || {}, ')).toBe(true);
    expect(js.endsWith(');\n')).toBe(true);
    expect(js).toContain('"API_URL":"https://api.example.com"');
    expect(js).toContain('"DEBUG":"true"');
  });

  test('escapes dangerous values in env.js too', () => {
    const js = generateEnvJs({ X: '</script>&<\u2028' });
    expect(js).not.toContain('</script>');
    expect(js).toContain('\\u003c/script\\u003e');
    expect(js).toContain('\\u0026');
    expect(js).toContain('\\u2028');
  });
});
