import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as repository from '../src/infrastructure/git/repository.js';
import { fixtureRepo, git, localGitConfig } from './helpers.js';

async function put(root: string, file: string, content = 'x\n'): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), content);
}

describe('Git repository module', { timeout: 60_000 }, () => {
  it('reads head and branch, and reports a detached HEAD as null', async () => {
    const root = await fixtureRepo();
    const head = await git(root, ['rev-parse', 'HEAD']);
    expect(await repository.head(root)).toBe(head);
    expect(await repository.branch(root)).toBe('fixture');
    await git(root, ['checkout', '--detach']);
    expect(await repository.branch(root)).toBeNull();
  });

  it('lists modified, staged, deleted and untracked files, including nested directories', async () => {
    const root = await fixtureRepo();
    await put(root, 'a.txt');
    await put(root, 'b.txt');
    await put(root, 'gone.txt');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-m', 'more']);
    expect(await repository.changes(root)).toEqual([]);
    await put(root, 'a.txt', 'changed\n');
    await put(root, 'b.txt', 'staged\n');
    await git(root, ['add', 'b.txt']);
    await rm(path.join(root, 'gone.txt'));
    await put(root, 'deep/er/new.txt');
    expect(await repository.changes(root)).toEqual(['a.txt', 'b.txt', 'deep/er/new.txt', 'gone.txt']);
  });

  it('reports both sides of a staged rename', async () => {
    const root = await fixtureRepo();
    await put(root, 'old name.txt', 'some content that is long enough to be detected as a rename\n');
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-m', 'more']);
    await rename(path.join(root, 'old name.txt'), path.join(root, 'new name.txt'));
    await git(root, ['add', '-A']);
    expect(await repository.changes(root)).toEqual(['new name.txt', 'old name.txt']);
  });

  it('handles spaces and non-ASCII names without quoting', async () => {
    const root = await fixtureRepo();
    await put(root, 'sp ace/ünï cødé.txt');
    await put(root, '日本語.txt');
    expect(await repository.changes(root)).toEqual(['sp ace/ünï cødé.txt', '日本語.txt'].sort());
  });

  it('does not report ignored files', async () => {
    const root = await fixtureRepo();
    await put(root, '.gitignore', 'ignored.txt\nbuild/\n');
    await git(root, ['add', '.gitignore']);
    await git(root, ['commit', '-m', 'ignore']);
    await put(root, 'ignored.txt');
    await put(root, 'build/out.txt');
    await put(root, 'kept.txt');
    expect(await repository.changes(root)).toEqual(['kept.txt']);
  });

  it('commits only the given paths and returns the new HEAD', async () => {
    const root = await fixtureRepo();
    await localGitConfig(root);
    await put(root, 'one.txt');
    await put(root, 'two.txt');
    const base = await repository.head(root);
    const created = await repository.commit(root, ['one.txt'], 'add one\n\nFlow-Plan: p\nFlow-Task: T1');
    expect(created).not.toBe(base);
    expect(created).toBe(await repository.head(root));
    expect(await git(root, ['show', '--name-only', '--format=', 'HEAD'])).toBe('one.txt');
    expect(await repository.changes(root)).toEqual(['two.txt']);
  });

  it('treats pathspec magic literally', async () => {
    const root = await fixtureRepo();
    await localGitConfig(root);
    await put(root, 'a.txt');
    await put(root, '[ab].txt');
    await repository.commit(root, ['[ab].txt'], 'bracket');
    expect(await git(root, ['show', '--name-only', '--format=', 'HEAD'])).toBe('[ab].txt');
    expect(await repository.changes(root)).toEqual(['a.txt']);
  });

  it('throws with git output when the commit fails', async () => {
    const root = await fixtureRepo();
    await localGitConfig(root);
    await put(root, 'one.txt');
    await expect(repository.commit(root, [], 'nothing')).rejects.toThrow('Nothing to commit');
    await mkdir(path.join(root, 'hooks'));
    const hook = path.join(root, 'hooks', 'commit-msg');
    await writeFile(hook, '#!/bin/sh\necho rejected-by-hook >&2\nexit 1\n', { mode: 0o755 });
    await git(root, ['config', 'core.hooksPath', path.join(root, 'hooks').replaceAll('\\', '/')]);
    const base = await repository.head(root);
    const outcome = await repository.commit(root, ['one.txt'], 'blocked').catch((error: unknown) => error);
    // Hooks run through Git's own shell on every platform.
    expect(outcome).toBeInstanceOf(Error);
    expect(String((outcome as Error).message)).toContain('rejected-by-hook');
    expect(await repository.head(root)).toBe(base);
  });

  it('observes parent and trailers, and returns null trailer without them', async () => {
    const root = await fixtureRepo();
    await localGitConfig(root);
    const base = await repository.head(root);
    expect(await repository.observe(root)).toEqual({ head: base, parent: null, trailer: null });
    await put(root, 'one.txt');
    const created = await repository.commit(root, ['one.txt'], 'flow(p/T1): one\n\nFlow-Plan: p\nFlow-Task: T1');
    expect(await repository.observe(root)).toEqual({
      head: created, parent: base, trailer: { planId: 'p', taskId: 'T1' },
    });
    await put(root, 'two.txt');
    await repository.commit(root, ['two.txt'], 'two\n\nFlow-Plan: p');
    expect((await repository.observe(root)).trailer).toBeNull();
  });

  it('diffs two commits as plain text, bounded, and flags truncation', async () => {
    const root = await fixtureRepo();
    const base = await repository.head(root);
    await put(root, 'sp ace/ünï.txt', 'first line\nsecond line\n');
    await repository.commit(root, ['sp ace/ünï.txt'], 'add');
    const tip = await repository.head(root);
    const full = await repository.diff(root, base, tip, 65536);
    expect(full.truncated).toBe(false);
    expect(full.text).toContain('+first line');
    expect(full.text).toContain('+second line');
    expect(full.text).not.toContain('\u001b[');
    expect(await repository.diff(root, tip, tip, 65536)).toEqual({ text: '', truncated: false });
    const exact = await repository.diff(root, base, tip, Buffer.byteLength(full.text));
    expect(exact).toEqual(full);
    const cut = await repository.diff(root, base, tip, 40);
    expect(cut.truncated).toBe(true);
    expect(Buffer.byteLength(cut.text)).toBeLessThanOrEqual(40);
    expect(full.text.startsWith(cut.text)).toBe(true);
  });

  it('refuses anything that is not a full commit id for a diff', async () => {
    const root = await fixtureRepo();
    const base = await repository.head(root);
    for (const bad of ['HEAD', '--output=x', base.slice(0, 7), '']) {
      await expect(repository.diff(root, bad, base, 1024), bad).rejects.toThrow();
    }
    await expect(repository.diff(root, 'e'.repeat(40), base, 1024)).rejects.toThrow('git diff failed');
  });
});
