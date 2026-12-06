import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePattern, isAllowed, parseUrl } from '../src/allowlist.ts';

test('exact and wildcard patterns respect hostname boundaries', () => {
  for (const [host, patterns, expected] of [
    ['example.com', ['example.com'], true],
    ['www.example.com', ['example.com'], false],
    ['www.example.com', ['*.example.com'], true],
    ['a.b.example.com', ['*.example.com'], true],
    ['example.com', ['*.example.com'], false],
    ['evilexample.com', ['*.example.com'], false],
    ['example.com', [], false],
    ['EXAMPLE.COM.', ['example.com'], true],
    ['例え.テスト', ['xn--r8jz45g.xn--zckzah'], true],
    ['127.0.0.1', ['127.0.0.1'], true],
    ['127.0.0.1', ['*.0.0.1'], false],
    ['[::1]', ['[::1]'], true],
  ] as const) assert.equal(isAllowed(host, [...patterns]), expected, host);
});

test('patterns normalize case, trailing dots, IDNs and IP literals', () => {
  assert.equal(normalizePattern('*.EXAMPLE.COM.'), '*.example.com');
  assert.equal(normalizePattern('例え.テスト'), 'xn--r8jz45g.xn--zckzah');
  assert.equal(normalizePattern('[0:0:0:0:0:0:0:1]'), '[::1]');
  assert.equal(normalizePattern('localhost'), 'localhost');
  for (const value of ['*', 'www.*.com', 'https://example.com', 'example.com:80',
    '', ' example.com', 'example.com/path', 'foo@bar.com', 'example.com?x',
    'example.com#x', 'example..com', '-foo.com', 'foo_.com']) {
    assert.throws(() => normalizePattern(value), value);
  }
});

test('only absolute HTTP and HTTPS URLs are accepted', () => {
  assert.equal(parseUrl('https://EXAMPLE.com./a').hostname, 'example.com.');
  for (const url of ['file:///tmp/a', 'ftp://example.com', 'example.com', 'no url']) {
    assert.throws(() => parseUrl(url));
  }
});

test('IPv6 patterns cannot include ports, including the HTTP default port', () => {
  for (const value of ['[::1]:80', '[::1]:8080', '[::1]:']) {
    assert.throws(() => normalizePattern(value), value);
  }
});
