import type { Writable } from 'node:stream';
import { isAllowed, parseUrl } from './allowlist.ts';

export interface FetchOptions {
  allow: string[];
  headers?: string[];
  include?: boolean;
  stdout?: Writable;
  stderr?: Writable;
}

function write(stream: Writable, data: string | Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => stream.write(data, error => error ? reject(error) : resolve()));
}

export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/gu, ' ');
}

export async function fetchUrl(value: string, options: FetchOptions): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  let code = 2;
  try {
    const url = parseUrl(value);
    const headers = new Headers();
    for (const header of options.headers ?? []) {
      const colon = header.indexOf(':');
      if (colon < 1) throw new Error('headers must use name:value syntax');
      headers.append(header.slice(0, colon), header.slice(colon + 1).trim());
    }
    if (!isAllowed(url.hostname, options.allow)) {
      code = 4;
      throw new Error(`denied: host "${url.hostname}" is not in allowlist`);
    }
    code = 5;
    const response = await fetch(url, { headers, redirect: 'manual' });
    if (options.include) {
      await write(stderr, `HTTP/1.1 ${response.status} ${response.statusText}\n`);
      for (const [name, value] of response.headers) await write(stderr, `${name}: ${value}\n`);
      await write(stderr, '\n');
    }
    if (response.body) {
      for await (const chunk of response.body) await write(stdout, chunk);
    }
    if (response.status >= 200 && response.status < 300) return 0;
    code = 3;
    throw new Error(`HTTP status ${response.status}`);
  } catch (error) {
    await write(stderr, `${errorMessage(error)}\n`);
    return code;
  }
}
