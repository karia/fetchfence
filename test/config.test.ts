import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { configPath, readConfig, updateConfig } from '../src/config.ts';

test('config path uses the injected home directory', () => {
  assert.equal(configPath('/home/test'), '/home/test/.config/fetchfence/config.json');
});

test('config path uses the account home regardless of environment variables', () => {
  for (const overrides of [
    { HOME: '/fake-home' },
    { FETCHFENCE_CONFIG: '/explicit' },
    { XDG_CONFIG_HOME: '/xdg' },
    { HOME: '/fake-home', FETCHFENCE_CONFIG: '/explicit', XDG_CONFIG_HOME: '/xdg' },
  ]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval',
      `import { configPath } from ${JSON.stringify(pathToFileURL(resolve('src/config.ts')).href)}; console.log(configPath());`,
    ], { env: { ...process.env, ...overrides }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), join(userInfo().homedir, '.config/fetchfence/config.json'));
  }
});

test('missing config is empty; additions and removals normalize and are idempotent', async t => {
  const dir = await mkdtemp(join(process.cwd(), '.fetchfence-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'nested/config.json');
  assert.deepEqual(await readConfig(path), { allow: [] });
  await updateConfig(path, 'EXAMPLE.COM.', true);
  await updateConfig(path, 'example.com', true);
  await updateConfig(path, '*.例え.テスト', true);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { allow: ['example.com', '*.xn--r8jz45g.xn--zckzah'] });
  await updateConfig(path, 'EXAMPLE.com', false);
  await updateConfig(path, 'absent.com', false);
  assert.deepEqual(await readConfig(path), { allow: ['*.xn--r8jz45g.xn--zckzah'] });
  await assert.rejects(updateConfig(path, '*', true));
});

test('malformed configs fail instead of silently allowing or overwriting', async t => {
  const dir = await mkdtemp(join(process.cwd(), '.fetchfence-bad-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.json');
  for (const content of ['{', 'null', '{}', '{"allow":"example.com"}', '{"allow":[3]}', '{"allow":["*"]}']) {
    await writeFile(path, content);
    await assert.rejects(readConfig(path));
    await assert.rejects(updateConfig(path, 'example.com', true));
    assert.equal(await readFile(path, 'utf8'), content);
  }
});
