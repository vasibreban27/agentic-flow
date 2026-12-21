import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ProviderAdapter } from '../../core/contracts/adapter.js';
import type { Config, Plan, State, StopReason } from '../../core/contracts/schemas.js';
import { assertBinding } from '../../core/state/approval.js';
import { selectWave } from '../../core/workflow/scheduler.js';
import { assertConsistent, finishBuild, integratedWave, startRun } from '../../core/workflow/transitions.js';
import { runIsolatedTask } from './isolated-task.js';
import { fastForwardIntegration, prepareIntegration } from './integration.js';
import type { IntegrationCheckpoint, WorkerCommit } from './integration.js';
import { createWorkerWorktree } from './worktrees.js';
import type { WorkerWorktree } from './worktrees.js';
import * as repository from './repository.js';

type Evidence = State['evidence'][number];
type PlanTask = Plan['tasks'][number];
type Stop = { reason: StopReason; taskId: string | null; detail: string };

export interface WaveWorker {
  taskId: string;
  lease: WorkerWorktree;
  status: 'allocated' | 'running' | 'complete' | 'stopped';
  commit: string | null;
  evidence: Evidence[];
  stop: Stop | null;
}

export interface WaveCheckpoint {
  schemaVersion: 1;
  planId: string;
  planHash: string;
  configHash: string;
  baseCommit: string;
  taskIds: string[];
  reservedCalls: number;
  startedAt: string;
  status: 'allocating' | 'running' | 'integrating' | 'complete' | 'blocked';
  workers: WaveWorker[];
  integration: IntegrationCheckpoint | null;
  stop: Stop | null;
}

export interface ParallelWavePorts {
  primaryRoot: string;
  adapterFor(task: PlanTask): ProviderAdapter;
  bindings(): Promise<{ planHash: string; configHash: string }>;
  compose(task: PlanTask, state: State, root: string): Promise<string>;
  load(): Promise<WaveCheckpoint | null>;
  save(checkpoint: WaveCheckpoint): Promise<void>;
  saveState(state: State): Promise<void>;
  now(): string;
  signal: AbortSignal;
  // Provider calls already spent on this plan (planning and review included).
  spentCalls?(): Promise<number>;
}

function workerCommits(checkpoint: WaveCheckpoint): WorkerCommit[] {
  return checkpoint.workers.map(worker => {
    if (worker.status !== 'complete' || worker.commit === null) throw new Error('Wave has an unverified worker');
    return { taskId: worker.taskId, lease: worker.lease, commit: worker.commit, evidence: worker.evidence };
  });
}

function samePath(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function validateCheckpoint(checkpoint: WaveCheckpoint, state: State, plan: Plan, config: Config, primaryRoot: string): void {
  if (checkpoint.schemaVersion !== 1 || checkpoint.planId !== plan.id || checkpoint.planHash !== state.planHash
    || checkpoint.configHash !== state.configHash || checkpoint.baseCommit !== state.expectedHead
    || checkpoint.taskIds.length < 1 || checkpoint.taskIds.length > config.execution.maxParallel
    || checkpoint.reservedCalls !== checkpoint.taskIds.length
    || checkpoint.workers.length > checkpoint.taskIds.length
    || checkpoint.workers.some((worker, index) => worker.taskId !== checkpoint.taskIds[index]
      || worker.lease.runId !== plan.id || worker.lease.taskId !== worker.taskId
      || worker.lease.baseCommit !== checkpoint.baseCommit || worker.lease.featureHead !== checkpoint.baseCommit
      || !samePath(worker.lease.primaryRoot, primaryRoot))
    || (checkpoint.integration !== null && (checkpoint.integration.planId !== plan.id
      || !samePath(checkpoint.integration.lease.primaryRoot, primaryRoot)
      || JSON.stringify(checkpoint.integration.workers) !== JSON.stringify(checkpoint.workers.map(worker => ({
        taskId: worker.taskId, commit: worker.commit,
      })))))) {
    throw new Error('Wave checkpoint does not match the approved plan');
  }
  if (checkpoint.taskIds.join('\0') !== selectWave(state, plan, config.execution.maxParallel,
    config.execution.maxAttemptsPerTask).join('\0')) throw new Error('Wave selection changed since checkpoint');
}

// Explicitly opted-in M4 dispatcher. The CLI checks the native linked-root
// readiness gate before sending a worker call.
export async function runParallelWave(
  state: State, plan: Plan, config: Config, ports: ParallelWavePorts,
  options: { optIn: true; resume?: WaveCheckpoint },
): Promise<{ state: State; checkpoint: WaveCheckpoint | null }> {
  assertConsistent(state, plan);
  assertBinding(state, plan, config, state.expectedHead);
  const primaryRoot = await realpath(ports.primaryRoot);
  let current = state;
  if (current.status === 'approved') {
    current = startRun(current, plan, ports.now());
    await ports.saveState(current);
  }
  if (current.status !== 'running') throw new Error('Parallel wave requires a running build');
  const taskIds = selectWave(current, plan, config.execution.maxParallel, config.execution.maxAttemptsPerTask);
  if (taskIds.length === 0) {
    if (current.tasks.some(task => task.status !== 'verified')) throw new Error('No eligible wave; inspect dependencies and attempt limits');
    current = finishBuild(current, plan, ports.now());
    await ports.saveState(current);
    return { state: current, checkpoint: null };
  }
  let checkpoint: WaveCheckpoint;
  if (options.resume === undefined) {
    const previous = await ports.load();
    if (previous?.planId === plan.id && previous.baseCommit === current.expectedHead) {
      throw new Error('Saved wave at this HEAD needs explicit checkpoint recovery');
    }
    const attempts = current.tasks.reduce((total, task) => total + task.attempts, 0);
    const spent = Math.max(attempts, await ports.spentCalls?.() ?? 0);
    if (spent + taskIds.length > config.execution.maxAgentCalls) throw new Error('Agent call budget cannot reserve this wave');
    checkpoint = { schemaVersion: 1, planId: plan.id, planHash: current.planHash,
      configHash: current.configHash, baseCommit: current.expectedHead, taskIds,
      reservedCalls: taskIds.length, startedAt: ports.now(), status: 'allocating',
      workers: [], integration: null, stop: null };
    await ports.save(checkpoint);
  } else {
    checkpoint = structuredClone(options.resume);
    validateCheckpoint(checkpoint, current, plan, config, primaryRoot);
    if (checkpoint.status === 'blocked') throw new Error('Blocked wave needs reviewed recovery; worktrees retained');
    if (checkpoint.workers.some(worker => worker.status === 'running')) {
      throw new Error('Interrupted worker may have consumed a call; inspect its worktree before recovery');
    }
  }
  if (checkpoint.status === 'allocating' || checkpoint.status === 'running') {
    const elapsed = Date.parse(ports.now()) - Date.parse(checkpoint.startedAt);
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > config.execution.maxRunMinutes * 60_000) {
      throw new Error('Wave run budget expired');
    }
  }
  if (checkpoint.status === 'allocating') {
    for (const taskId of taskIds.slice(checkpoint.workers.length)) {
      const lease = await createWorkerWorktree(ports.primaryRoot, current.expectedHead, current.expectedHead, plan.id, taskId,
        config.execution.worktreeLinks);
      checkpoint.workers.push({ taskId, lease, status: 'allocated', commit: null, evidence: [], stop: null });
      await ports.save(checkpoint);
    }
    checkpoint.status = 'running';
    await ports.save(checkpoint);
  }
  if (checkpoint.status === 'running') {
    const pending = checkpoint.workers.filter(worker => worker.status === 'allocated');
    for (const worker of pending) worker.status = 'running';
    await ports.save(checkpoint); // reservation is durable before either provider call
    let saves = Promise.resolve();
    const results = await Promise.allSettled(pending.map(async worker => {
      const task = plan.tasks.find(item => item.id === worker.taskId)!;
      try {
        const result = await runIsolatedTask(worker.lease, current, plan, config, worker.taskId, {
          adapter: ports.adapterFor(task), bindings: ports.bindings, compose: ports.compose,
          now: ports.now, signal: ports.signal,
        });
        saves = saves.then(async () => {
          worker.evidence = result.evidence;
          worker.commit = result.outcome.commit ?? null;
          worker.stop = result.outcome.stop === undefined ? null : { ...result.outcome.stop, taskId: worker.taskId };
          worker.status = worker.stop === null ? 'complete' : 'stopped';
          await ports.save(checkpoint);
        });
        await saves;
      } catch (error) {
        saves = saves.then(async () => {
          worker.status = 'stopped';
          worker.stop = { reason: 'blocked', taskId: worker.taskId,
            detail: error instanceof Error ? error.message : String(error) };
          await ports.save(checkpoint);
        });
        await saves;
      }
    }));
    const rejected = results.find(result => result.status === 'rejected');
    if (rejected?.status === 'rejected') throw rejected.reason;
    const stopped = checkpoint.workers.find(worker => worker.status === 'stopped');
    if (stopped) {
      checkpoint.status = 'blocked';
      checkpoint.stop = stopped.stop;
      await ports.save(checkpoint);
      return { state: current, checkpoint };
    }
    checkpoint.status = 'integrating';
    await ports.save(checkpoint);
  }
  if (checkpoint.status === 'integrating') {
    const workers = workerCommits(checkpoint);
    const integrationPorts = { save: async (value: IntegrationCheckpoint) => {
      checkpoint.integration = structuredClone(value);
      await ports.save(checkpoint);
    }, now: ports.now, signal: ports.signal };
    const integration = checkpoint.integration?.status === 'ready' || checkpoint.integration?.status === 'complete'
      ? checkpoint.integration
      : await prepareIntegration(current, plan, config, workers, integrationPorts,
        checkpoint.integration?.status === 'integrating' ? checkpoint.integration : undefined);
    if (integration.status === 'blocked') {
      checkpoint.status = 'blocked';
      checkpoint.stop = { reason: integration.stop?.reason ?? 'blocked', taskId: null,
        detail: integration.stop?.detail ?? 'Integration stopped' };
      await ports.save(checkpoint);
      return { state: current, checkpoint };
    }
    checkpoint.integration = await fastForwardIntegration(current, plan, config,
      integration.status === 'complete' ? { ...integration, status: 'ready' } : integration, integrationPorts);
    checkpoint.status = 'complete';
    await ports.save(checkpoint);
  }
  if (checkpoint.status !== 'complete' || checkpoint.integration?.status !== 'complete') {
    throw new Error('Wave did not reach a complete integration');
  }
  // A saved completion may precede the state write. Revalidate the Git gate
  // before applying that one state event on recovery.
  const confirmed = await fastForwardIntegration(current, plan, config,
    { ...checkpoint.integration, status: 'ready' }, {
      save: async () => {}, now: ports.now, signal: ports.signal,
    });
  if (confirmed.finalHead !== await repository.head(ports.primaryRoot)) {
    throw new Error('Completed wave does not match the feature branch');
  }
  current = integratedWave(current, plan, checkpoint.integration.integrated,
    checkpoint.workers.flatMap(worker => worker.evidence), ports.now());
  await ports.saveState(current);
  return { state: current, checkpoint };
}
