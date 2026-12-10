import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { roleSchema } from '../src/core/contracts/schemas.js';
import {
  assetRoot, loadRole, loadShared, loadSkill, parseSkill, skillNames,
} from '../src/infrastructure/assets/load.js';

const read = (...parts: string[]) => readFile(path.join(assetRoot, ...parts), 'utf8');
const lines = (text: string) => text.replace(/\r\n/g, '\n').split('\n').length - 1;
const forbidden = /claude|codex|gpt|opus|sonnet/i;

describe('role and skill assets', () => {
  it('ships one shared policy and five roles within the size limits', async () => {
    const shared = await loadShared();
    expect(shared.length).toBeGreaterThan(0);
    expect(lines(await read('agents', 'shared.md'))).toBeLessThanOrEqual(40);
    for (const role of roleSchema.options) {
      expect(lines(await read('agents', `${role}.md`)), role).toBeLessThanOrEqual(40);
      expect((await loadRole(role)).length, role).toBeGreaterThan(0);
    }
  });
  it('ships seven skills whose frontmatter name equals the directory', async () => {
    expect([...skillNames].sort()).toEqual(['build', 'debug', 'plan', 'refactor', 'review', 'status', 'verify']);
    for (const name of skillNames) {
      const raw = await read('skills', name, 'SKILL.md');
      expect(lines(raw), name).toBeLessThanOrEqual(100);
      const parsed = parseSkill(raw);
      expect(parsed.name).toBe(name);
      expect(parsed.description.length).toBeGreaterThan(0);
      expect(parsed.description).not.toMatch(/[\r\n]/);
      const body = await loadSkill(name);
      expect(body).toBe(parsed.body);
      expect(body).not.toContain('---\nname:');
      expect(body.length).toBeGreaterThan(0);
    }
  });
  it('keeps provider and model names out of every asset', async () => {
    const files = [
      path.join('agents', 'shared.md'), ...roleSchema.options.map(role => path.join('agents', `${role}.md`)),
      ...skillNames.map(name => path.join('skills', name, 'SKILL.md')),
    ];
    for (const file of files) expect(await read(file), file).not.toMatch(forbidden);
  });
  it('rejects unknown names and malformed frontmatter', async () => {
    await expect(loadRole('../shared' as never)).rejects.toThrow();
    await expect(loadSkill('..' as never)).rejects.toThrow();
    expect(() => parseSkill('no frontmatter')).toThrow('frontmatter');
    expect(() => parseSkill('---\nname: a\n---\nbody')).toThrow('description');
    expect(() => parseSkill('---\nname: a\ndescription: one\n---\nbody')).not.toThrow();
    expect(parseSkill('---\r\nname: a\r\ndescription: one\r\n---\r\nbody\r\n')).toMatchObject({ name: 'a', body: 'body\n' });
  });
  it('resolves the asset root two directories above the module for src and dist alike', () => {
    expect(path.basename(assetRoot)).not.toBe('infrastructure');
    expect(assetRoot).toBe(path.resolve(import.meta.dirname, '..'));
  });
});
