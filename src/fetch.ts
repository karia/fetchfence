import type { Writable } from 'node:stream';
import { isAllowed, parseUrl } from './allowlist.ts';

export interface FetchOptions {
  allow: string[];
  headers?: string[];
  include?: boolean;
  timeout?: number;
  maxBytes?: number;
  maxRedirects?: number;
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
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let code = 2;
  try {
    let url = parseUrl(value);
    const timeout = options.timeout ?? 30;
    const maxBytes = options.maxBytes ?? 5000000;
    const maxRedirects = options.maxRedirects ?? 5;
    if (!Number.isFinite(timeout) || timeout <= 0 || !Number.isFinite(timeout * 1000) ||
        !Number.isSafeInteger(maxBytes) || maxBytes < 0 ||
        !Number.isSafeInteger(maxRedirects) || maxRedirects < 0) {
      throw new Error('timeout must be positive; max-bytes and max-redirects must be nonnegative integers');
    }
    const headers = new Headers();
    for (const header of options.headers ?? []) {
      const colon = header.indexOf(':');
      if (colon < 1) throw new Error('headers must use name:value syntax');
      headers.append(header.slice(0, colon), header.slice(colon + 1).trim());
    }
    const deadline = Date.now() + timeout * 1000;
    const scheduleTimeout = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) controller.abort(new Error('request timed out'));
      else timer = setTimeout(scheduleTimeout, Math.min(remaining, 2147483647));
    };
    scheduleTimeout();
    for (let redirects = 0; ; redirects++) {
      code = 2;
      if (!isAllowed(url.hostname, options.allow)) {
        code = 4;
        throw new Error(`denied: host "${url.hostname}" is not in allowlist`);
      }
      code = 5;
      const response = await fetch(url, { headers, redirect: 'manual', signal: controller.signal });
      if (options.include) {
        await write(stderr, `HTTP/1.1 ${response.status} ${response.statusText}\n`);
        for (const [name, value] of response.headers) await write(stderr, `${name}: ${value}\n`);
        await write(stderr, '\n');
      }
      const location = response.headers.get('location');
      if ([301, 302, 303, 307, 308].includes(response.status) && location !== null) {
        await response.body?.cancel();
        if (redirects >= maxRedirects) throw new Error('maximum redirects exceeded');
        code = 2;
        const next = parseUrl(new URL(location, url).href);
        if (next.origin !== url.origin) {
          for (const name of ['authorization', 'cookie', 'proxy-authorization', 'host']) headers.delete(name);
        }
        url = next;
        continue;
      }
      let received = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          const remaining = maxBytes - received;
          if (chunk.length > remaining) {
            if (remaining > 0) await write(stdout, chunk.subarray(0, remaining));
            code = 6;
            throw new Error('response exceeded --max-bytes');
          }
          await write(stdout, chunk);
          received += chunk.length;
        }
      }
      if (response.status >= 200 && response.status < 300) return 0;
      code = 3;
      throw new Error(`HTTP status ${response.status}`);
    }
  } catch (error) {
    await write(stderr, `${errorMessage(error)}\n`);
    return code;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
