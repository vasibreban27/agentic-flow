import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Config, Plan, State } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { runParallelWave } from '../src/infrastructure/git/parallel-wave.js';
import type { WaveCheckpoint } from '../src/infrastructure/git/parallel-wave.js';
import { releaseWorkerWorktree } from '../src/infrastructure/git/worktrees.js';
import * as repository from '../src/infrastructure/git/repository.js';
import { defaultConfig, fixtureRepo, samplePlan, scriptedAdapter, testNow } from './helpers.js';

async function setup(dependent = false, maxAgentCalls = 12) {
  const root = await fixtureRepo();
  await mkdir(path.join(root, '.flow'));
  const store = new JsonStore(root);
  await store.initializeIgnore();
  const base = await repository.head(root);
  const config: Config = { ...defaultConfig(), execution: { ...defaultConfig().execution, maxParallel: 2, maxAgentCalls },
    checks: { pass: { executable: process.execPath, args: ['-e', 'process.exit(0)'], cwd: '.', timeoutSeconds: 30,
      evidence: { type: 'exit-code' } } } };
  const first = samplePlan().tasks[0]!;
  const plan: Plan = { ...samplePlan(), baseCommit: base, tasks: [
    { ...first, id: 'T1', owns: ['one.txt'], checks: ['pass'] },
    { ...first, id: 'T2', dependsOn: dependent ? ['T1'] : [], owns: ['two.txt'], checks: ['pass'] },
  ] };
  const state = approve(draftState(plan, config, testNow), plan, config, base, testNow);
  let savedState: State = state;
  let checkpoint: WaveCheckpoint | null = null;
  const saves: WaveCheckpoint[] = [];
  const adapter = scriptedAdapter(async request => {
    await writeFile(path.join(request.cwd, request.taskId === 'T1' ? 'one.txt' : 'two.txt'), `${request.taskId}\n`);
    return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
      filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
  });
  const ports = {
    primaryRoot: root, adapterFor: () => adapter,
    bindings: async () => ({ planHash: state.planHash, configHash: state.configHash }),
    compose: async () => 'task', now: () => testNow, signal: new AbortController().signal,
    load: async () => checkpoint,
    save: async (value: WaveCheckpoint) => {
      checkpoint = structuredClone(value); saves.push(structuredClone(value));
      await store.write(`waves/${plan.id}.json`, value);
    },
    saveState: async (value: State) => { savedState = value; },
  };
  const release = async (value: WaveCheckpoint) => {
    if (value.integration) await releaseWorkerWorktree(value.integration.lease,
      value.integration.finalHead ?? value.integration.integrated.at(-1)?.commit ?? base);
    for (const worker of value.workers) {
      await releaseWorkerWorktree(worker.lease, worker.commit ?? base);
    }
  };
  return { root, base, config, plan, state, ports, release, saves,
    get checkpoint() { return checkpoint; }, get savedState() { return savedState; } };
}

describe('M4 parallel wave dispatcher', { timeout: 120_000 }, () => {
  it('runs two fake workers concurrently and integrates them in plan order', async () => {
    const h = await setup();
    let active = 0;
    let peak = 0;
    let releaseCalls!: () => void;
    const barrier = new Promise<void>(resolve => { releaseCalls = resolve; });
    const adapter = scriptedAdapter(async request => {
      active += 1;
      peak = Math.max(peak, active);
      if (active === 2) releaseCalls();
      await barrier;
      await writeFile(path.join(request.cwd, request.taskId === 'T1' ? 'one.txt' : 'two.txt'), `${request.taskId}\n`);
      active -= 1;
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    });
    const result = await runParallelWave(h.state, h.plan, h.config,
      { ...h.ports, adapterFor: () => adapter }, { optIn: true });
    expect(peak).toBe(2);
    expect(result.checkpoint?.workers.map(worker => worker.status)).toEqual(['complete', 'complete']);
    expect(result.checkpoint?.integration?.integrated.map(item => item.taskId)).toEqual(['T1', 'T2']);
    expect(result.state.tasks.map(task => task.status)).toEqual(['verified', 'verified']);
    expect(result.state.lastEvent.event).toBe('integrate-wave');
    expect(result.state.expectedHead).toBe(await repository.head(h.root));
    expect(h.saves[0]).toMatchObject({ status: 'allocating', reservedCalls: 2, workers: [] });
    expect(h.saves.filter(value => value.status === 'running' && value.workers.some(worker => worker.status === 'complete')).length).toBeGreaterThan(0);
    expect((await readFile(path.join(h.root, 'one.txt'), 'utf8')).replaceAll('\r\n', '\n')).toBe('T1\n');
    expect((await readFile(path.join(h.root, 'two.txt'), 'utf8')).replaceAll('\r\n', '\n')).toBe('T2\n');
    await h.release(result.checkpoint!);
  });

  it('uses a one-worker wave until its dependency is integrated', async () => {
    const h = await setup(true);
    const first = await runParallelWave(h.state, h.plan, h.config, h.ports, { optIn: true });
    expect(first.checkpoint?.taskIds).toEqual(['T1']);
    await h.release(first.checkpoint!);
    const second = await runParallelWave(first.state, h.plan, h.config, h.ports, { optIn: true });
    expect(second.checkpoint?.taskIds).toEqual(['T2']);
    expect(second.state.tasks.map(task => task.status)).toEqual(['verified', 'verified']);
    await h.release(second.checkpoint!);
  });

  it('reserves the call budget before creating worktrees or calling providers', async () => {
    const h = await setup(false, 1);
    await expect(runParallelWave(h.state, h.plan, h.config, h.ports, { optIn: true })).rejects.toThrow('budget');
    expect(h.checkpoint).toBeNull();
    expect(await repository.head(h.root)).toBe(h.base);
  });

  it('recovers after fast-forward but before the state write without another worker call', async () => {
    const h = await setup();
    let fail = true;
    const ports = { ...h.ports, saveState: async (value: State) => {
      if (value.expectedHead !== h.base && fail) { fail = false; throw new Error('simulated state interruption'); }
      await h.ports.saveState(value);
    } };
    await expect(runParallelWave(h.state, h.plan, h.config, ports, { optIn: true })).rejects.toThrow('simulated');
    const saved = h.checkpoint;
    expect(saved?.status).toBe('complete');
    const recovered = await runParallelWave(h.savedState, h.plan, h.config,
      { ...h.ports, adapterFor: () => scriptedAdapter(() => { throw new Error('duplicate call'); }) },
      { optIn: true, resume: saved! });
    expect(recovered.state.expectedHead).toBe(await repository.head(h.root));
    expect(recovered.state.tasks.map(task => task.attempts)).toEqual([1, 1]);
    await h.release(saved!);
  });

  it('retains a failed worker and leaves the feature branch unchanged', async () => {
    const h = await setup();
    const adapter = scriptedAdapter(async request => {
      await writeFile(path.join(request.cwd, request.taskId === 'T1' ? 'one.txt' : 'outside.txt'), 'work\n');
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    });
    const result = await runParallelWave(h.state, h.plan, h.config,
      { ...h.ports, adapterFor: () => adapter }, { optIn: true });
    expect(result.checkpoint?.status).toBe('blocked');
    expect(result.checkpoint?.stop?.reason).toBe('scope');
    expect(await repository.head(h.root)).toBe(h.base);
    expect(result.state.tasks.every(task => task.status === 'pending')).toBe(true);
    expect(result.checkpoint?.integration).toBeNull();
  });

  it('does not repeat an interrupted worker call on checkpoint recovery', async () => {
    const h = await setup();
    const ports = { ...h.ports, save: async (value: WaveCheckpoint) => {
      await h.ports.save(value);
      if (value.status === 'running' && value.workers.every(worker => worker.status === 'running')) {
        throw new Error('simulated dispatch interruption');
      }
    } };
    await expect(runParallelWave(h.state, h.plan, h.config, ports, { optIn: true })).rejects.toThrow('simulated');
    const saved = h.checkpoint!;
    expect(saved.workers.map(worker => worker.status)).toEqual(['running', 'running']);
    await expect(runParallelWave(h.savedState, h.plan, h.config, h.ports,
      { optIn: true, resume: saved })).rejects.toThrow('Interrupted worker');
    await expect(runParallelWave(h.savedState, h.plan, h.config, h.ports,
      { optIn: true })).rejects.toThrow('explicit checkpoint recovery');
    expect(await repository.head(h.root)).toBe(h.base);
    await h.release(saved);
  });
});
