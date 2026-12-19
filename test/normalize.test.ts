import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import {
  generateSlug,
  NormalizeError,
  normalizeFiles,
  normalizePath,
  sanitizeSlug,
} from '../src/lib/normalize';

const enc = (value: string) => new TextEncoder().encode(value);
const dec = (value: Uint8Array) => new TextDecoder().decode(value);

describe('normalizePath', () => {
  test('normalizes slashes and dot segments', () => {
    expect(normalizePath('./assets//css/site.css')).toBe('assets/css/site.css');
    expect(normalizePath('folder\\sub\\index.html')).toBe('folder/sub/index.html');
  });

  test('rejects traversal, absolute paths and null bytes', () => {
    expect(() => normalizePath('../evil.txt')).toThrow(NormalizeError);
    expect(() => normalizePath('folder/../../evil.txt')).toThrow(NormalizeError);
    expect(() => normalizePath('/etc/passwd')).toThrow(NormalizeError);
    expect(() => normalizePath('/index.html')).toThrow(NormalizeError);
    expect(() => normalizePath('bad\0name.html')).toThrow(NormalizeError);
    expect(() => normalizePath('')).toThrow(NormalizeError);
    expect(() => normalizePath('a/..')).toThrow(NormalizeError);
  });
});

describe('slug helpers', () => {
  test('sanitizeSlug keeps only [a-z0-9-]', () => {
    expect(sanitizeSlug('My Cool Site!!')).toBe('my-cool-site');
    expect(sanitizeSlug('  --Hello__World--  ')).toBe('hello-world');
    expect(sanitizeSlug('UPPER case 123')).toBe('upper-case-123');
    expect(sanitizeSlug('***')).toBe('');
  });

  test('generateSlug is readable', () => {
    const slug = generateSlug();
    expect(slug).toMatch(/^[a-z]+-[a-z]+-\d{4}$/);
    expect(sanitizeSlug(slug)).toBe(slug);
  });
});

describe('normalizeFiles', () => {
  test('renames a single HTML file to index.html', () => {
    const data = enc('<h1>Hello</h1>');
    const files = normalizeFiles([{ path: 'about.html', data }]);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe('index.html');
    expect(dec(files[0].data)).toBe('<h1>Hello</h1>');
  });

  test('renames a single .htm file to index.html', () => {
    const files = normalizeFiles([{ path: 'page.htm', data: enc('hi') }]);
    expect(files[0].path).toBe('index.html');
  });

  test('renames a single HTML file nested in a path', () => {
    const files = normalizeFiles([{ path: 'site/about.html', data: enc('hi') }]);
    expect(files[0].path).toBe('index.html');
  });

  test('strips a common single root folder prefix', () => {
    const files = normalizeFiles([
      { path: 'my-site/index.html', data: enc('<html>') },
      { path: 'my-site/app.js', data: enc('console.log(1)') },
      { path: 'my-site/css/style.css', data: enc('body{}') },
    ]);
    expect(files.map((f) => f.path).sort()).toEqual([
      'app.js',
      'css/style.css',
      'index.html',
    ]);
  });

  test('strips nested common root folders', () => {
    const files = normalizeFiles([
      { path: 'outer/inner/index.html', data: enc('a') },
      { path: 'outer/inner/assets/a.txt', data: enc('b') },
    ]);
    expect(files.map((f) => f.path).sort()).toEqual(['assets/a.txt', 'index.html']);
  });

  test('renames a single root HTML file when there is no index.html', () => {
    const files = normalizeFiles([
      { path: 'folder/home.html', data: enc('home') },
      { path: 'folder/styles.css', data: enc('body{}') },
    ]);
    expect(files.map((f) => f.path).sort()).toEqual(['index.html', 'styles.css']);
  });

  test('keeps index.html when present alongside other html files', () => {
    const files = normalizeFiles([
      { path: 'folder/index.html', data: enc('index') },
      { path: 'folder/other.html', data: enc('other') },
    ]);
    expect(files.map((f) => f.path).sort()).toEqual(['index.html', 'other.html']);
  });

  test('does not rename when there are multiple root HTML files', () => {
    const files = normalizeFiles([
      { path: 'folder/a.html', data: enc('a') },
      { path: 'folder/b.html', data: enc('b') },
      { path: 'folder/c.css', data: enc('c') },
    ]);
    expect(files.map((f) => f.path).sort()).toEqual(['a.html', 'b.html', 'c.css']);
  });

  test('extracts a zip archive, ignoring __MACOSX and .DS_Store', () => {
    const zip = zipSync({
      'site/': new Uint8Array(0),
      'site/index.html': strToU8('<h1>Zip</h1>'),
      'site/assets/app.js': strToU8('console.log("zip")'),
      'site/__MACOSX/._index.html': strToU8('junk'),
      'site/.DS_Store': strToU8('junk'),
      '__MACOSX/._other': strToU8('junk'),
    });
    const files = normalizeFiles([{ path: 'bundle.zip', data: zip }]);
    expect(files.map((f) => f.path).sort()).toEqual(['assets/app.js', 'index.html']);
    const html = files.find((f) => f.path === 'index.html')!;
    expect(dec(html.data)).toBe('<h1>Zip</h1>');
  });

  test('zip with a single root HTML file renames it to index.html', () => {
    const zip = zipSync({
      'landing/hello.html': strToU8('<p>Hello</p>'),
      'landing/style.css': strToU8('p{}'),
    });
    const files = normalizeFiles([{ path: 'landing.zip', data: zip }]);
    expect(files.map((f) => f.path).sort()).toEqual(['index.html', 'style.css']);
  });

  test('rejects invalid zip data', () => {
    expect(() =>
      normalizeFiles([{ path: 'broken.zip', data: enc('not a zip') }])
    ).toThrow(NormalizeError);
  });

  test('rejects zip slip entries', () => {
    const zip = zipSync({ '../evil.txt': strToU8('evil') });
    expect(() => normalizeFiles([{ path: 'evil.zip', data: zip }])).toThrow(
      NormalizeError
    );
  });

  test('rejects traversal paths in uploads', () => {
    expect(() =>
      normalizeFiles([{ path: '../secret.txt', data: enc('x') }])
    ).toThrow(NormalizeError);
    expect(() =>
      normalizeFiles([{ path: '/abs.txt', data: enc('x') }])
    ).toThrow(NormalizeError);
    expect(() =>
      normalizeFiles([{ path: 'bad\0.txt', data: enc('x') }])
    ).toThrow(NormalizeError);
  });

  test('rejects duplicate paths and empty input', () => {
    expect(() =>
      normalizeFiles([
        { path: 'a.txt', data: enc('1') },
        { path: './a.txt', data: enc('2') },
      ])
    ).toThrow(NormalizeError);
    expect(() => normalizeFiles([])).toThrow(NormalizeError);
  });
});
