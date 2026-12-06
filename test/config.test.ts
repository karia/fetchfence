import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configPath, readConfig, updateConfig } from '../src/config.ts';

test('config path follows explicit, XDG and home precedence', () => {
  assert.equal(configPath({ HTTPGATE_CONFIG: '/explicit', XDG_CONFIG_HOME: '/xdg' }), '/explicit');
  assert.equal(configPath({ XDG_CONFIG_HOME: '/xdg' }), '/xdg/httpgate/config.json');
  assert.equal(configPath({}, '/home/test'), '/home/test/.config/httpgate/config.json');
});

test('missing config is empty; additions and removals normalize and are idempotent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'httpgate-config-'));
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
  const dir = await mkdtemp(join(tmpdir(), 'httpgate-bad-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.json');
  for (const content of ['{', 'null', '{}', '{"allow":"example.com"}', '{"allow":[3]}', '{"allow":["*"]}']) {
    await writeFile(path, content);
    await assert.rejects(readConfig(path));
    await assert.rejects(updateConfig(path, 'example.com', true));
    assert.equal(await readFile(path, 'utf8'), content);
  }
});
