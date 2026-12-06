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
