import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorkerWorktree, inspectWorkerWorktree, releaseWorkerWorktree } from '../src/infrastructure/git/worktrees.js';
import { fixtureRepo, git } from './helpers.js';

describe('M4 Flow-owned worktrees', { timeout: 60_000 }, () => {
  it('creates a detached tree outside the checkout at the recorded base', async () => {
    const root = await fixtureRepo();
    const base = await git(root, ['rev-parse', 'HEAD']);
    const lease = await createWorkerWorktree(root, base, base, 'run1', 'T1');
    expect(path.relative(root, lease.worktreePath).startsWith('..')).toBe(true);
    expect(path.dirname(lease.leaseDir)).toBe(await realpath(path.join(os.homedir(), '.agentic-flow', 'worktrees')));
    expect(lease).toMatchObject({ primaryRoot: await realpath(root), featureBranch: 'fixture', featureHead: base, baseCommit: base, runId: 'run1', taskId: 'T1' });
    expect(await git(lease.worktreePath, ['rev-parse', 'HEAD'])).toBe(base);
    expect(await git(lease.worktreePath, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => 'detached')).toBe('detached');
    expect(await inspectWorkerWorktree(lease)).toMatchObject({ head: base, clean: true, detached: true });
    expect(JSON.parse(await readFile(path.join(lease.leaseDir, 'lease.json'), 'utf8'))).toEqual(lease);
    expect(await git(root, ['status', '--porcelain'])).toBe('');
    await releaseWorkerWorktree(lease, base);
    await expect(readFile(path.join(lease.leaseDir, 'lease.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(root, ['status', '--porcelain'])).toBe('');
  });

  it('refuses a moved or dirty primary checkout before allocation', async () => {
    const root = await fixtureRepo();
    const base = await git(root, ['rev-parse', 'HEAD']);
    await expect(createWorkerWorktree(root, '1'.repeat(40), base, 'run1', 'T1')).rejects.toThrow('HEAD');
    await writeFile(path.join(root, 'untracked.txt'), 'user work\n');
    await expect(createWorkerWorktree(root, base, base, 'run1', 'T1')).rejects.toThrow('clean');
  });

  it('keeps dirty and committed failed worktrees for inspection', async () => {
    const root = await fixtureRepo();
    const base = await git(root, ['rev-parse', 'HEAD']);
    const lease = await createWorkerWorktree(root, base, base, 'run2', 'T1');
    await writeFile(path.join(lease.worktreePath, 'new.txt'), 'work\n');
    await expect(releaseWorkerWorktree(lease, base)).rejects.toThrow('not clean');
    await git(lease.worktreePath, ['add', 'new.txt']);
    await git(lease.worktreePath, ['commit', '-m', 'test worker']);
    const newHead = await git(lease.worktreePath, ['rev-parse', 'HEAD']);
    await expect(releaseWorkerWorktree(lease, base)).rejects.toThrow('HEAD');
    expect(await inspectWorkerWorktree(lease)).toMatchObject({ head: newHead, clean: true });
    await releaseWorkerWorktree(lease, newHead);
  });

  it('refuses cleanup when the lease manifest is missing after an interruption', async () => {
    const root = await fixtureRepo();
    const base = await git(root, ['rev-parse', 'HEAD']);
    const lease = await createWorkerWorktree(root, base, base, 'run3', 'T1');
    await rm(path.join(lease.leaseDir, 'lease.json'));
    await expect(releaseWorkerWorktree(lease, base)).rejects.toThrow('lease manifest');
    expect(await git(lease.worktreePath, ['rev-parse', 'HEAD'])).toBe(base);
    await writeFile(path.join(lease.leaseDir, 'lease.json'), `${JSON.stringify(lease)}\n`);
    await releaseWorkerWorktree(lease, base);
  });

  it('rejects a linked worktree as the primary checkout', async () => {
    const root = await fixtureRepo();
    const base = await git(root, ['rev-parse', 'HEAD']);
    const lease = await createWorkerWorktree(root, base, base, 'run4', 'T1');
    await expect(createWorkerWorktree(lease.worktreePath, base, base, 'run4', 'T2')).rejects.toThrow('primary checkout');
    await releaseWorkerWorktree(lease, base);
  });
});
