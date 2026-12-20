import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultConfig, fixtureRepo, git, samplePlan, scriptedAdapter, testNow } from './helpers.js';
import type { Config, Plan } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { runIsolatedTask } from '../src/infrastructure/git/isolated-task.js';
import { createWorkerWorktree, releaseWorkerWorktree } from '../src/infrastructure/git/worktrees.js';

async function setup() {
  const root = await fixtureRepo();
  const base = await git(root, ['rev-parse', 'HEAD']);
  const config: Config = { ...defaultConfig(), checks: {
    pass: { executable: process.execPath, args: ['-e', "if (require('node:fs').readFileSync('src/one.txt', 'utf8') !== 'done\\n') process.exit(1)"],
      cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' } },
  } };
  const first = samplePlan().tasks[0]!;
  const plan: Plan = { ...samplePlan(), baseCommit: base, tasks: [{ ...first, owns: ['src/one.txt'], checks: ['pass'] }] };
  const state = approve(draftState(plan, config, testNow), plan, config, base, testNow);
  const lease = await createWorkerWorktree(root, base, base, plan.id, first.id);
  const bindings = async () => ({ planHash: state.planHash, configHash: state.configHash });
  return { root, base, config, plan, state, lease, bindings };
}

describe('isolated worker task', { timeout: 60_000 }, () => {
  it('runs a fake worker and check in its worktree, leaving the feature checkout untouched', async () => {
    const h = await setup();
    const requests: string[] = [];
    const adapter = scriptedAdapter(async request => {
      requests.push(request.cwd);
      await writeFile(path.join(request.cwd, 'src/one.txt'), 'done\n');
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    });
    await mkdir(path.join(h.lease.worktreePath, 'src'));
    const result = await runIsolatedTask(h.lease, h.state, h.plan, h.config, 'T1', {
      adapter, bindings: h.bindings, compose: async () => 'task', now: () => testNow, signal: new AbortController().signal,
    });
    expect(result.outcome.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(result.evidence).toMatchObject([{ checkId: 'pass', outcome: 'pass' }]);
    expect(requests).toEqual([h.lease.worktreePath]);
    expect(await git(h.root, ['rev-parse', 'HEAD'])).toBe(h.base);
    expect(await git(h.root, ['status', '--porcelain'])).toBe('');
    await expect(readFile(path.join(h.root, 'src/one.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    await releaseWorkerWorktree(h.lease, result.outcome.commit!);
  });

  it('blocks an out-of-scope change and retains the worktree', async () => {
    const h = await setup();
    const adapter = scriptedAdapter(async request => {
      await writeFile(path.join(request.cwd, 'other.txt'), 'unexpected\n');
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    });
    const result = await runIsolatedTask(h.lease, h.state, h.plan, h.config, 'T1', {
      adapter, bindings: h.bindings, compose: async () => 'task', now: () => testNow, signal: new AbortController().signal,
    });
    expect(result.outcome.stop?.reason).toBe('scope');
    expect(await git(h.root, ['status', '--porcelain'])).toBe('');
    await expect(releaseWorkerWorktree(h.lease, h.base)).rejects.toThrow('not clean');
    await rm(path.join(h.lease.worktreePath, 'other.txt'));
    await releaseWorkerWorktree(h.lease, h.base);
  });

  it('rejects changed approval bindings before dispatch', async () => {
    const h = await setup();
    let called = false;
    const adapter = scriptedAdapter(() => { called = true; return {}; });
    await expect(runIsolatedTask(h.lease, h.state, h.plan, h.config, 'T1', {
      adapter, bindings: async () => ({ planHash: '0'.repeat(64), configHash: h.state.configHash }),
      compose: async () => 'task', now: () => testNow, signal: new AbortController().signal,
    })).rejects.toThrow('binding');
    expect(called).toBe(false);
    await releaseWorkerWorktree(h.lease, h.base);
  });

  it('refuses integration when the primary branch moves during a worker call', async () => {
    const h = await setup();
    await mkdir(path.join(h.lease.worktreePath, 'src'));
    const adapter = scriptedAdapter(async request => {
      await writeFile(path.join(request.cwd, 'src/one.txt'), 'done\n');
      await writeFile(path.join(h.root, 'user.txt'), 'external work\n');
      await git(h.root, ['add', 'user.txt']);
      await git(h.root, ['commit', '-m', 'external work']);
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    });
    const result = await runIsolatedTask(h.lease, h.state, h.plan, h.config, 'T1', {
      adapter, bindings: h.bindings, compose: async () => 'task', now: () => testNow, signal: new AbortController().signal,
    });
    expect(result.outcome.stop?.reason).toBe('scope');
    expect(result.outcome.stop?.detail).toContain('Primary checkout changed');
    expect(await git(h.root, ['show', '--format=', '--name-only', 'HEAD'])).toBe('user.txt');
    await releaseWorkerWorktree(h.lease, await git(h.lease.worktreePath, ['rev-parse', 'HEAD']));
  });
});
