import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { normalizePattern } from './allowlist.ts';

export function configPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env.FETCHFENCE_CONFIG || join(env.XDG_CONFIG_HOME || join(home, '.config'), 'fetchfence/config.json');
}

export async function readConfig(path: string): Promise<{ allow: string[] }> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { allow: [] };
    throw error;
  }
  const config: unknown = JSON.parse(text);
  if (!config || typeof config !== 'object' || !('allow' in config) ||
      !Array.isArray(config.allow) || !config.allow.every(value => typeof value === 'string')) {
    throw new Error('config must contain an allow array of strings');
  }
  return { allow: config.allow.map(normalizePattern) };
}

export async function updateConfig(path: string, pattern: string, add: boolean): Promise<void> {
  const normalized = normalizePattern(pattern);
  const { allow } = await readConfig(path);
  const updated = add ? [...new Set([...allow, normalized])] : allow.filter(value => value !== normalized);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ allow: updated }, null, 2)}\n`);
}
