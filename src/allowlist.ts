import { isIP } from 'node:net';

function normalizeHost(value: string): string {
  if (!value || /[\s/@?#%\\]/u.test(value)) throw new Error('invalid hostname');
  const url = new URL(`http://${value}`);
  if (url.port || url.hostname !== url.host) throw new Error('ports are not allowed in patterns');
  const host = url.hostname.toLowerCase().replace(/\.$/u, '');
  if (!isIP(host.replace(/^\[|\]$/gu, '')) &&
      (host.length > 253 || !host.split('.').every(label =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)))) {
    throw new Error('invalid hostname');
  }
  return host;
}

export function normalizePattern(value: string): string {
  const wildcard = value.startsWith('*.');
  const source = wildcard ? value.slice(2) : value;
  if (source.includes('*') || (source.includes(':') && !(source.startsWith('[') && source.endsWith(']')))) {
    throw new Error('invalid allowlist pattern');
  }
  const host = normalizeHost(source);
  return wildcard ? `*.${host}` : host;
}

export function isAllowed(hostname: string, patterns: string[]): boolean {
  const host = normalizeHost(hostname);
  const ip = isIP(host.replace(/^\[|\]$/gu, ''));
  return patterns.some(value => {
    const pattern = normalizePattern(value);
    return pattern.startsWith('*.')
      ? !ip && host.endsWith(pattern.slice(1))
      : host === pattern;
  });
}

export function parseUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('only HTTP/HTTPS URLs are supported');
  return url;
}
