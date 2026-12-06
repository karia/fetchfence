import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'node:http';

function cli(args: string[], path: string, closeStdout?: 'before-output' | 'after-first-chunk') {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveResult, reject) => {
    const bootstrap = `
      import os from 'node:os';
      import { syncBuiltinESMExports } from 'node:module';
      os.userInfo = () => ({ homedir: ${JSON.stringify(dirname(dirname(dirname(path))))} });
      syncBuiltinESMExports();
    `;
    const child = spawn(process.execPath, [
      '--import', `data:text/javascript,${encodeURIComponent(bootstrap)}`, resolve('src/cli.ts'), ...args,
    ]);
    let stdout = '';
    let stderr = '';
    if (closeStdout === 'before-output') child.stdout.destroy();
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (closeStdout === 'after-first-chunk') child.stdout.destroy();
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolveResult({ code, stdout, stderr }));
  });
}

async function config(t: { after: (fn: () => unknown) => void }) {
  const dir = await mkdtemp(join(process.cwd(), '.fetchfence-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, '.config/fetchfence/config.json');
  await mkdir(dirname(path), { recursive: true });
  return path;
}

test('every command has English Output, Exit codes and Examples help sections', async t => {
  const path = await config(t);
  for (const command of [[], ['fetch'], ['config'], ['config', 'show'], ['config', 'add-host'], ['config', 'remove-host'], ['config', 'check']]) {
    const result = await cli([...command, '--help'], path);
    assert.equal(result.code, 0, result.stderr);
    for (const heading of ['Usage:', 'Output:', 'Exit codes:', 'Examples:']) assert.ok(result.stdout.includes(heading), `${command}: ${heading}`);
    assert.equal(result.stderr, '');
  }
  for (const args of [[], ['config']]) {
    const result = await cli(args, path);
    assert.equal(result.code, 2);
    assert.match(result.stdout, /Usage:/);
  }
});

test('config add-host, remove-host, show and offline check work end to end', async t => {
  const path = await config(t);
  let result = await cli(['config', 'show'], path);
  assert.equal(result.code, 0);
  assert.ok(result.stdout.includes(path));
  assert.match(result.stdout, /"allow": \[\]/);
  result = await cli(['config', 'check', 'http://127.0.0.1:1'], path);
  assert.equal(result.code, 4);
  assert.match(result.stderr, /denied:/);
  assert.equal((await cli(['config', 'add-host', 'EXAMPLE.COM.'], path)).code, 0);
  assert.equal((await cli(['config', 'add-host', '*.example.com'], path)).code, 0);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { allow: ['example.com', '*.example.com'] });
  result = await cli(['config', 'check', 'https://WWW.EXAMPLE.COM./'], path);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /allowed/);
  assert.equal((await cli(['config', 'remove-host', 'EXAMPLE.com'], path)).code, 0);
  assert.equal((await cli(['config', 'check', 'https://example.com'], path)).code, 4);
  assert.equal((await cli(['config', 'remove-host', 'www.example.com'], path)).code, 0);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { allow: ['*.example.com'] });
  assert.equal((await cli(['config', 'check', 'https://www.example.com'], path)).code, 0);
  assert.equal((await cli(['config', 'remove-host', '*.example.com'], path)).code, 0);
  assert.equal((await cli(['config', 'check', 'https://www.example.com'], path)).code, 4);
  assert.equal((await cli(['config', 'check', 'file:///tmp/a'], path)).code, 2);
  assert.equal((await cli(['config', 'add-host', '*'], path)).code, 2);
});

test('previous config command names are rejected without changing the allowlist', async t => {
  const path = await config(t);
  const contents = '{"allow":["example.com"]}';
  await writeFile(path, contents);
  for (const name of [`allow`, `deny`]) {
    const result = await cli(['config', name, 'example.com'], path);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /^error:/);
    assert.equal(await readFile(path, 'utf8'), contents);
  }
});

test('help describes host management and exact pattern removal', async t => {
  const path = await config(t);
  for (const command of [[], ['config']]) {
    const result = await cli([...command, '--help'], path);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /config add-host/);
  }
  const result = await cli(['config', 'remove-host', '--help'], path);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /removes a pattern exactly as it was registered/i);
  assert.match(result.stdout, /no deny entries/i);
  assert.match(result.stdout, /anything not listed is already blocked/i);
});

test('CLI argument errors and malformed config return 2 with one diagnostic line', async t => {
  const path = await config(t);
  for (const args of [
    ['unknown'], ['--unknown'], ['fetch'], ['fetch', 'http://localhost', 'extra'],
    ['config', 'add-host'], ['config', 'nope'], ['config', 'show', 'extra'],
    ['fetch', '--timeout', 'abc', 'http://localhost'], ['fetch', '--timeout', '0', 'http://localhost'],
    ['fetch', '--timeout', '', 'http://localhost'], ['fetch', '--max-bytes', '-1', 'http://localhost'],
    ['fetch', '--max-bytes', '1.2', 'http://localhost'], ['fetch', '--max-redirects', 'Infinity', 'http://localhost'],
    ['fetch', '--header', 'bad', 'http://localhost'],
  ]) {
    const result = await cli(args, path);
    assert.equal(result.code, 2, args.join(' '));
    assert.equal(result.stderr.trim().split('\n').length, 1);
    assert.ok(result.stderr.trim());
  }
  await writeFile(path, '{');
  for (const args of [['config', 'show'], ['fetch', 'https://example.com']]) {
    const result = await cli(args, path);
    assert.equal(result.code, 2);
    assert.equal(result.stderr.trim().split('\n').length, 1);
  }
});

test('CLI forwards fetch options and returns transfer exit codes', async t => {
  const path = await config(t);
  await writeFile(path, '{"allow":["127.0.0.1"]}');
  const instance = createServer((req, res) => {
    if (req.url === '/stall') return;
    if (req.url === '/redirect') { res.writeHead(302, { location: '/' }); res.end(); return; }
    if (req.url === '/headers') { res.end(req.headers['x-test']); return; }
    res.writeHead(req.url === '/error' ? 404 : 200, { 'x-test': 'yes' });
    res.end('body');
  });
  await new Promise<void>(resolveReady => instance.listen(0, '127.0.0.1', resolveReady));
  t.after(() => { instance.closeAllConnections(); instance.close(); });
  const address = instance.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  let result = await cli(['fetch', '--include', url], path);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'body');
  assert.match(result.stderr, /HTTP\/1.1 200 OK/);
  result = await cli(['fetch', '--header', 'X-Test:one', '--header', 'X-Test:two', `${url}/headers`], path);
  assert.equal(result.stdout, 'one, two');
  assert.equal((await cli(['fetch', `${url}/error`], path)).code, 3);
  assert.equal((await cli(['fetch', url.replace('127.0.0.1', 'localhost')], path)).code, 4);
  assert.equal((await cli(['fetch', '--timeout', '0.02', `${url}/stall`], path)).code, 5);
  result = await cli(['fetch', '--max-bytes', '2', url], path);
  assert.equal(result.code, 6);
  assert.equal(result.stdout, 'bo');
  assert.equal((await cli(['fetch', '--max-redirects', '0', `${url}/redirect`], path)).code, 5);
});

test('fetch exits quietly and closes the HTTP connection when its stdout reader closes', { timeout: 10000 }, async t => {
  const path = await config(t);
  await writeFile(path, '{"allow":["127.0.0.1"]}');
  let sent = 0;
  let connectionClosed!: () => void;
  const closed = new Promise<void>(resolveClosed => { connectionClosed = resolveClosed; });
  const instance = createServer((_req, res) => {
    const chunk = Buffer.alloc(65536, 'a');
    const timer = setInterval(() => {
      res.write(chunk);
      if (++sent === 1024) {
        clearInterval(timer);
        res.end();
      }
    }, 2);
    res.on('close', () => { clearInterval(timer); connectionClosed(); });
  });
  t.after(() => { instance.closeAllConnections(); instance.close(); });
  await new Promise<void>(resolveReady => instance.listen(0, '127.0.0.1', resolveReady));
  const address = instance.address();
  assert.ok(address && typeof address !== 'string');
  const result = await cli([
    'fetch', '--max-bytes', '100000000', `http://127.0.0.1:${address.port}`,
  ], path, 'after-first-chunk');
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(result.stdout.length > 0);
  await closed;
  assert.ok(sent < 1024, `download continued for ${sent} chunks`);
});

test('help and config output exit quietly when their stdout reader closes', async t => {
  const path = await config(t);
  for (const args of [['--help'], ['config', 'show']]) {
    const result = await cli(args, path, 'before-output');
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
  }
});
