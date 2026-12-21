import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { validateConfig, validatePlan } from '../src/core/policy/validate.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { defaultConfig, samplePlan, tempRoot } from './helpers.js';

it.each(['../escape', '/tmp/file', 'C:/secret', 'C:\\secret', 'src/../../file', 'src\\file',
  'src/./file', 'src//file', 'src/file:stream', 'src/CON.txt', 'src/file.', 'src/file ', 'src/\0file',
  '.env', 'src/.env.example', '.git/config', '.flow/config.json', '.github/workflows/ci.yml',
  '.codex/config.toml', 'keys/id_rsa', 'cert.pem', 'src/AGENTS.md', '.claude.json', '.npmrc', '.mcp.json',
  'hooks/pre-commit', '.husky/pre-commit', 'tools/.githooks/pre-commit'])('rejects unsafe plan path %s', async input => {
  const root = await tempRoot();
  const plan = samplePlan();
  await expect(validatePlan({ ...plan, tasks: [{ ...plan.tasks[0], owns: [input] }] }, defaultConfig(), root)).rejects.toThrow();
  await expect(validatePlan({ ...plan, tasks: [{ ...plan.tasks[0], readFirst: [input] }] }, defaultConfig(), root)).rejects.toThrow();
});
it('accepts nested source folders named hooks', async () => {
  const plan = samplePlan();
  await expect(validatePlan({ ...plan, tasks: [{ ...plan.tasks[0], owns: ['src/hooks/useThing.ts'] }] }, defaultConfig(), await tempRoot())).resolves.toBeTruthy();
});
it('refuses MCP servers instead of silently ignoring them', async () => {
  await expect(validateConfig({ ...defaultConfig(), mcp: { enabledServers: ['docs'] } }, await tempRoot())).rejects.toThrow('not supported');
});
it('validates new files using existing ancestors and rejects symlink/junction escapes', async () => {
  const root = await tempRoot();
  const outside = await tempRoot();
  await symlink(outside, path.join(root, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(validatePlan(samplePlan(), defaultConfig(), root)).rejects.toThrow('Symlink');
  const config = { ...defaultConfig(), checks: { unit: { executable: 'node', args: [], cwd: 'src/new', timeoutSeconds: 1, evidence: { type: 'exit-code' } } } };
  await expect(validateConfig(config, root)).rejects.toThrow('Symlink');
});
it('rejects Flow state redirected through a junction', async () => {
  const root = await tempRoot();
  const outside = await tempRoot();
  await symlink(outside, path.join(root, '.flow'), process.platform === 'win32' ? 'junction' : 'dir');
  const store = new JsonStore(root);
  await expect(store.locked(() => store.write('config.json', {}))).rejects.toThrow('Symlink');
});
it('rejects traversal through storage keys and malformed/oversized JSON', async () => {
  const root = await tempRoot();
  const store = new JsonStore(root);
  await expect(store.write('../escape.json', {})).rejects.toThrow();
  await mkdir(path.join(root, '.flow'));
  await writeFile(path.join(root, '.flow', 'broken.json'), '{');
  await expect(store.read('broken.json')).rejects.toThrow();
  await writeFile(path.join(root, '.flow', 'large.json'), ' '.repeat(1048577));
  await expect(store.read('large.json')).rejects.toThrow('size limit');
});
