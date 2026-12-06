import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import { Writable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { fetchUrl } from '../src/fetch.ts';
import type { FetchOptions } from '../src/fetch.ts';

async function server(t: { after: (fn: () => unknown) => void }, handler: RequestListener) {
  const instance = createServer(handler);
  await new Promise<void>(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    instance.close(error => error ? reject(error) : resolve());
    instance.closeAllConnections();
  }));
  const address = instance.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

async function run(url: string, options: Partial<FetchOptions> = {}) {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const sink = (chunks: Buffer[]) => new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
  const code = await fetchUrl(url, {
    allow: ['127.0.0.1'], stdout: sink(stdout), stderr: sink(stderr), ...options,
  });
  return { code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

test('GET preserves raw bytes and only includes headers on stderr when requested', async t => {
  const body = Buffer.from([0, 255, 128, 10, 13]);
  const url = await server(t, (req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers['x-test'], 'one, two');
    res.writeHead(201, { 'x-response': 'yes' });
    res.end(body);
  });
  const result = await run(url, { headers: ['X-Test:one', 'X-Test:two'], include: true });
  assert.equal(result.code, 0);
  assert.deepEqual(result.stdout, body);
  assert.match(result.stderr, /HTTP\/1.1 201 Created/);
  assert.match(result.stderr, /x-response: yes/);
  assert.equal((await run(await server(t, (_req, res) => res.end('ok')))).stderr, '');
});

test('non-2xx responses retain their body and return code 3 with one error line', async t => {
  for (const status of [301, 304, 404, 500]) {
    const url = await server(t, (_req, res) => { res.writeHead(status); res.end('error body'); });
    const result = await run(url);
    assert.equal(result.code, 3);
    assert.equal(result.stdout.toString(), status === 304 ? '' : 'error body');
    assert.equal(result.stderr.trim().split('\n').length, 1);
  }
});

test('gzip content is decompressed without text conversion', async t => {
  const body = Buffer.from([255, 0, 254]);
  const url = await server(t, (_req, res) => {
    res.writeHead(200, { 'content-encoding': 'gzip' });
    res.end(gzipSync(body));
  });
  assert.deepEqual((await run(url)).stdout, body);
});

test('invalid URLs return 2 and unlisted hosts return 4 before any request', async t => {
  let hits = 0;
  const url = await server(t, (_req, res) => { hits++; res.end('unexpected'); });
  for (const value of ['invalid', 'file:///etc/passwd']) assert.equal((await run(value)).code, 2);
  const result = await run(url, { allow: [] });
  assert.equal(result.code, 4);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /denied:/);
  assert.equal(hits, 0);
});

test('connection and interrupted-body errors return 5', async t => {
  const url = await server(t, (_req, res) => {
    res.writeHead(200, { 'content-length': '100' });
    res.write('partial');
    setTimeout(() => res.destroy(), 10);
  });
  assert.equal((await run(url)).code, 5);
  const closed = createServer();
  await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
  const address = closed.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>(resolve => closed.close(() => resolve()));
  assert.equal((await run(`http://127.0.0.1:${address.port}`)).code, 5);
});

test('each redirect destination is checked before contact', async t => {
  let hits = 0;
  const target = await server(t, (_req, res) => { hits++; res.end('target'); });
  const source = await server(t, (_req, res) => {
    res.writeHead(302, { location: target.replace('127.0.0.1', 'localhost') });
    res.end('redirect body');
  });
  const denied = await run(source);
  assert.equal(denied.code, 4);
  assert.equal(denied.stdout.length, 0);
  assert.equal(hits, 0);
  const allowed = await run(source, { allow: ['127.0.0.1', 'localhost'] });
  assert.equal(allowed.code, 0);
  assert.equal(allowed.stdout.toString(), 'target');
  assert.equal(hits, 1);
});

test('relative redirects and redirect limits work for each redirect status', async t => {
  for (const status of [301, 302, 303, 307, 308]) {
    let hits = 0;
    const url = await server(t, (req, res) => {
      hits++;
      if (req.url === '/done') res.end('done');
      else { res.writeHead(status, { location: '/done' }); res.end(); }
    });
    assert.equal((await run(url, { maxRedirects: 0 })).code, 5);
    assert.equal(hits, 1);
    assert.equal((await run(url, { maxRedirects: 1 })).stdout.toString(), 'done');
  }
  const loop = await server(t, (_req, res) => { res.writeHead(302, { location: '/' }); res.end(); });
  assert.equal((await run(loop)).code, 5);
  const invalid = await server(t, (_req, res) => { res.writeHead(302, { location: 'file:///tmp/a' }); res.end(); });
  assert.equal((await run(invalid)).code, 2);
});

test('cross-origin redirects do not forward credentials', async t => {
  const target = await server(t, (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers['proxy-authorization'], undefined);
    assert.equal(req.headers['x-test'], 'retained');
    res.end('ok');
  });
  const source = await server(t, (_req, res) => { res.writeHead(302, { location: target }); res.end(); });
  assert.equal((await run(source, { headers: ['Authorization:secret', 'Cookie:secret', 'Proxy-Authorization:secret', 'X-Test:retained'] })).code, 0);
});

test('max bytes limits decompressed output, including zero and exact boundaries', async t => {
  const body = Buffer.alloc(10000, 'a');
  const url = await server(t, (_req, res) => {
    res.writeHead(200, { 'content-encoding': 'gzip' }); res.end(gzipSync(body));
  });
  for (const maxBytes of [0, 1, 9999, 10000]) {
    const result = await run(url, { maxBytes });
    assert.equal(result.code, maxBytes < body.length ? 6 : 0);
    assert.equal(result.stdout.length, maxBytes);
  }
  const large = await server(t, (_req, res) => res.end(Buffer.alloc(5000001)));
  const result = await run(large);
  assert.equal(result.code, 6);
  assert.equal(result.stdout.length, 5000000);
});

test('timeout covers stalled headers, stalled bodies, and the full redirect chain', async t => {
  const headers = await server(t, () => {});
  assert.equal((await run(headers, { timeout: 0.03 })).code, 5);
  const body = await server(t, (_req, res) => { res.writeHead(200); res.write('partial'); });
  const result = await run(body, { timeout: 0.03 });
  assert.equal(result.code, 5);
  assert.equal(result.stdout.toString(), 'partial');
  const chain = await server(t, (req, res) => {
    setTimeout(() => {
      const step = Number(req.url?.slice(1) || 0);
      if (step === 3) res.end('done');
      else { res.writeHead(302, { location: `/${step + 1}` }); res.end(); }
    }, 30);
  });
  assert.equal((await run(chain, { timeout: 0.07 })).code, 5);
});

test('invalid limits and headers fail before making a request', async t => {
  let hits = 0;
  const url = await server(t, (_req, res) => { hits++; res.end(); });
  for (const options of [
    { timeout: 0 }, { timeout: -1 }, { timeout: NaN }, { timeout: Infinity },
    { maxBytes: -1 }, { maxBytes: 1.5 }, { maxRedirects: -1 }, { maxRedirects: 1.5 },
    { headers: ['invalid'] }, { headers: [':value'] }, { headers: ['Bad Header:x'] },
    { headers: ['X-Test:hi\nInjected:yes'] },
  ]) assert.equal((await run(url, options)).code, 2);
  assert.equal(hits, 0);
});
