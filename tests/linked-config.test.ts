import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectHasConfiguration } from '../src/adapters/shared.js';
import { createWorkerWorktree, releaseWorkerWorktree } from '../src/infrastructure/git/worktrees.js';
import { fixtureRepo, git, tempRoot } from './helpers.js';

describe('linked Git root provider configuration', { timeout: 60_000 }, () => {
  it('allows a Flow worktree only after inspecting primary project configuration metadata', async () => {
    const root = await fixtureRepo();
    const base = await git(root, ['rev-parse', 'HEAD']);
    const lease = await createWorkerWorktree(root, base, base, 'demo', 'T1');
    const names = ['.claude/settings.json'];
    expect(await projectHasConfiguration(lease.worktreePath, names)).toBe(false);
    await mkdir(path.join(root, '.claude'));
    await writeFile(path.join(root, names[0]!), 'fixture metadata only\n');
    expect(await projectHasConfiguration(lease.worktreePath, names)).toBe(true);
    await releaseWorkerWorktree(lease, base);
  });

  it('blocks local provider configuration and malformed Git indirection', async () => {
    const root = await fixtureRepo();
    const base = await git(root, ['rev-parse', 'HEAD']);
    const lease = await createWorkerWorktree(root, base, base, 'demo', 'T2');
    await mkdir(path.join(lease.worktreePath, '.codex'));
    await writeFile(path.join(lease.worktreePath, '.codex/config.toml'), 'fixture metadata only\n');
    expect(await projectHasConfiguration(lease.worktreePath, ['.codex/config.toml'])).toBe(true);
    await rm(path.join(lease.worktreePath, '.codex'), { recursive: true });
    await releaseWorkerWorktree(lease, base);
    const unknown = await tempRoot();
    await writeFile(path.join(unknown, '.git'), 'gitdir: /not/a/Flow/worktree\n');
    expect(await projectHasConfiguration(unknown, ['.codex/config.toml'])).toBe(true);
  });
});
