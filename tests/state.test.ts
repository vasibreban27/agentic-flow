import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { tempRoot } from './helpers.js';

it('atomically replaces complete snapshots and ignores interrupted temporary files', async () => {
  const root = await tempRoot();
  const store = new JsonStore(root);
  await store.write('state/demo.json', { version: 1 });
  await writeFile(path.join(root, '.flow/state/demo.json.interrupted.tmp'), '{');
  expect(await store.read('state/demo.json')).toEqual({ version: 1 });
  await store.write('state/demo.json', { version: 2 });
  expect(await store.read('state/demo.json')).toEqual({ version: 2 });
  expect(await readdir(path.join(root, '.flow/state'))).toEqual(['demo.json', 'demo.json.interrupted.tmp']);
});
it('preserves the previous snapshot and removes its temp file if serialization fails', async () => {
  const root = await tempRoot();
  const store = new JsonStore(root);
  await store.write('state/demo.json', { valid: true });
  await expect(store.write('state/demo.json', { bigint: 1n })).rejects.toThrow();
  expect(await store.read('state/demo.json')).toEqual({ valid: true });
  expect(await readdir(path.join(root, '.flow/state'))).toEqual(['demo.json']);
});
it('serializes mutations, releases on error and refuses stale locks', async () => {
  const root = await tempRoot();
  const store = new JsonStore(root);
  await store.locked(async () => {
    await expect(store.locked(async () => undefined)).rejects.toThrow('locked');
  });
  await expect(store.locked(async () => { throw new Error('interrupted'); })).rejects.toThrow('interrupted');
  await store.locked(async () => undefined);
  await writeFile(path.join(root, '.flow/state/mutation.lock'), 'stale');
  const action = vi.fn();
  await expect(store.locked(action)).rejects.toThrow('manual recovery');
  expect(action).not.toHaveBeenCalled();
});
it('does not overwrite an existing ignore file', async () => {
  const root = await tempRoot();
  await mkdir(path.join(root, '.flow'));
  const ignore = path.join(root, '.flow/.gitignore');
  await writeFile(ignore, 'existing\n');
  await new JsonStore(root).initializeIgnore();
  expect(await readFile(ignore, 'utf8')).toBe('existing\n');
});
