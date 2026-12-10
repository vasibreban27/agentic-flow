import { open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roleSchema } from '../../core/contracts/schemas.js';
import type { z } from 'zod';

export const skillNames = ['plan', 'build', 'verify', 'review', 'debug', 'refactor', 'status'] as const;
export type SkillName = typeof skillNames[number];
type Role = z.infer<typeof roleSchema>;

const maxBytes = 64 * 1024;
// src/infrastructure/assets and dist/infrastructure/assets are the same distance from the root.
export const assetRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

async function readAsset(...parts: string[]): Promise<string> {
  const handle = await open(path.join(assetRoot, ...parts), 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`Asset is not a regular file: ${parts.join('/')}`);
    if (stat.size > maxBytes) throw new Error(`Asset exceeds ${maxBytes} bytes: ${parts.join('/')}`);
    return (await handle.readFile({ encoding: 'utf8' })).replace(/\r\n/g, '\n');
  } finally { await handle.close(); }
}

export function parseSkill(raw: string): { name: string; description: string; body: string } {
  const text = raw.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (match === null) throw new Error('Skill has no frontmatter');
  const values = new Map<string, string>();
  for (const line of (match[1] ?? '').split('\n')) {
    const pair = /^(name|description):[ \t]*(.*)$/.exec(line);
    if (pair !== null && pair[1] !== undefined && !values.has(pair[1])) values.set(pair[1], (pair[2] ?? '').trim());
  }
  const name = values.get('name');
  const description = values.get('description');
  if (name === undefined || name === '') throw new Error('Skill frontmatter needs a name');
  if (description === undefined || description === '') throw new Error('Skill frontmatter needs a description');
  return { name, description, body: text.slice(match[0].length) };
}

export async function loadShared(): Promise<string> {
  return readAsset('agents', 'shared.md');
}
export async function loadRole(role: Role): Promise<string> {
  return readAsset('agents', `${roleSchema.parse(role)}.md`);
}
export async function loadSkill(name: SkillName): Promise<string> {
  if (!skillNames.includes(name)) throw new Error(`Unknown skill: ${String(name)}`);
  const parsed = parseSkill(await readAsset('skills', name, 'SKILL.md'));
  if (parsed.name !== name) throw new Error(`Skill ${name} declares the name ${parsed.name}`);
  return parsed.body;
}
