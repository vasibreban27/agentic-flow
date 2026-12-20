import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Config, Plan, State } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import * as repository from '../src/infrastructure/git/repository.js';
import { fastForwardIntegration, prepareIntegration } from '../src/infrastructure/git/integration.js';
import type { IntegrationCheckpoint, IntegrationPorts, WorkerCommit } from '../src/infrastructure/git/integration.js';
import { createWorkerWorktree, releaseWorkerWorktree } from '../src/infrastructure/git/worktrees.js';
import { defaultConfig, fixtureRepo, git, samplePlan, testNow } from './helpers.js';

async function setup(checkExit = 0) {
  const root = await fixtureRepo();
  await mkdir(path.join(root, '.flow'));
  const store = new JsonStore(root);
  await store.initializeIgnore();
  const base = await repository.head(root);
  const config: Config = { ...defaultConfig(), execution: { ...defaultConfig().execution, maxParallel: 2 }, checks: {
    pass: { executable: process.execPath, args: ['-e', `process.exit(${checkExit})`], cwd: '.', timeoutSeconds: 30,
      evidence: { type: 'exit-code' } },
  } };
  const first = samplePlan().tasks[0]!;
  const plan: Plan = { ...samplePlan(), baseCommit: base, tasks: [
    { ...first, id: 'T1', owns: ['one.txt'], checks: ['pass'] },
    { ...first, id: 'T2', owns: ['two.txt'], checks: ['pass'] },
  ] };
  const state: State = approve(draftState(plan, config, testNow), plan, config, base, testNow);
  const workers: WorkerCommit[] = [];
  for (const [taskId, file] of [['T1', 'one.txt'], ['T2', 'two.txt']]) {
    const lease = await createWorkerWorktree(root, base, base, plan.id, taskId!);
    await writeFile(path.join(lease.worktreePath, file!), `${taskId}\n`);
    const commit = await repository.commit(lease.worktreePath, [file!],
      `flow(${plan.id}/${taskId}): test\n\nFlow-Plan: ${plan.id}\nFlow-Task: ${taskId}`);
    workers.push({ taskId: taskId!, commit, lease, evidence: [{
      checkId: 'pass', taskId: taskId!, type: 'exit-code', outcome: 'pass', exitCode: 0,
      metricValue: null, commit: base, recordedAt: testNow,
    }] });
  }
  const checkpoints: IntegrationCheckpoint[] = [];
  const ports: IntegrationPorts = {
    save: async checkpoint => {
      await store.write('integration/demo.json', checkpoint);
      checkpoints.push(structuredClone(checkpoint));
    },
    now: () => testNow, signal: new AbortController().signal,
  };
  const release = async (checkpoint: IntegrationCheckpoint) => {
    await releaseWorkerWorktree(checkpoint.lease, checkpoint.integrated.at(-1)?.commit ?? base);
    for (const worker of workers) await releaseWorkerWorktree(worker.lease, worker.commit);
  };
  return { root, base, config, plan, state, workers, store, ports, checkpoints, release };
}

describe('M4 integration gate', { timeout: 120_000 }, () => {
  it('cherry-picks in plan order, runs approved checks and fast-forwards only when ready', async () => {
    const h = await setup();
    const ready = await prepareIntegration(h.state, h.plan, h.config, [h.workers[1]!, h.workers[0]!], h.ports);
    expect(ready.status).toBe('ready');
    expect(ready.integrated.map(item => item.taskId)).toEqual(['T1', 'T2']);
    expect(ready.checks).toMatchObject([{ checkId: 'pass', outcome: 'pass' }]);
    expect(await repository.head(h.root)).toBe(h.base);
    expect(h.checkpoints[0]).toMatchObject({ status: 'integrating', integrated: [] });
    const done = await fastForwardIntegration(h.state, h.plan, h.config, ready, h.ports);
    expect(done.status).toBe('complete');
    expect(await repository.head(h.root)).toBe(ready.finalHead);
    expect(await repository.changes(h.root)).toEqual([]);
    expect(await git(h.root, ['show', '--format=', '--name-only', 'HEAD'])).toBe('two.txt');
    await h.release(done);
  });

  it('leaves the feature branch unchanged after an integration check fails', async () => {
    const h = await setup(1);
    const blocked = await prepareIntegration(h.state, h.plan, h.config, h.workers, h.ports);
    expect(blocked).toMatchObject({ status: 'blocked', stop: { reason: 'blocked' } });
    expect(await repository.head(h.root)).toBe(h.base);
    await h.release(blocked);
  });

  it('refuses a moved feature branch without overwriting user work', async () => {
    const h = await setup();
    const ready = await prepareIntegration(h.state, h.plan, h.config, h.workers, h.ports);
    await writeFile(path.join(h.root, 'user.txt'), 'external work\n');
    await repository.commit(h.root, ['user.txt'], 'external work');
    const moved = await repository.head(h.root);
    await expect(fastForwardIntegration(h.state, h.plan, h.config, ready, h.ports)).rejects.toThrow('HEAD moved');
    expect(await repository.head(h.root)).toBe(moved);
    await h.release(ready);
  });

  it('refuses an ignored file that a fast-forward would replace', async () => {
    const h = await setup();
    const ready = await prepareIntegration(h.state, h.plan, h.config, h.workers, h.ports);
    await writeFile(path.join(h.root, '.git/info/exclude'), 'one.txt\n');
    await writeFile(path.join(h.root, 'one.txt'), 'private local content\n');
    expect(await repository.changes(h.root)).toEqual([]);
    await expect(fastForwardIntegration(h.state, h.plan, h.config, ready, h.ports)).rejects.toThrow('ignored or untracked');
    expect(await repository.head(h.root)).toBe(h.base);
    expect(await readFile(path.join(h.root, 'one.txt'), 'utf8')).toBe('private local content\n');
    await h.release(ready);
  });

  it('reconciles a fast-forward completed before its checkpoint write', async () => {
    const h = await setup();
    const ready = await prepareIntegration(h.state, h.plan, h.config, h.workers, h.ports);
    await git(h.root, ['merge', '--ff-only', ready.finalHead!]);
    const done = await fastForwardIntegration(h.state, h.plan, h.config, ready, h.ports);
    expect(done.status).toBe('complete');
    expect(await repository.head(h.root)).toBe(ready.finalHead);
    await h.release(done);
  });

  it('reconciles a cherry-pick completed before its checkpoint write', async () => {
    const h = await setup();
    let interrupted = false;
    const failing: IntegrationPorts = { ...h.ports, save: async checkpoint => {
      if (!interrupted && checkpoint.integrated.length === 1) {
        interrupted = true;
        throw new Error('simulated checkpoint interruption');
      }
      await h.ports.save(checkpoint);
    } };
    await expect(prepareIntegration(h.state, h.plan, h.config, h.workers, failing)).rejects.toThrow('simulated');
    const saved = await h.store.read('integration/demo.json') as IntegrationCheckpoint;
    expect(saved.integrated).toEqual([]);
    const ready = await prepareIntegration(h.state, h.plan, h.config, h.workers, h.ports, saved);
    expect(ready.integrated.map(item => item.taskId)).toEqual(['T1', 'T2']);
    expect(ready.status).toBe('ready');
    await h.release(ready);
  });
});
