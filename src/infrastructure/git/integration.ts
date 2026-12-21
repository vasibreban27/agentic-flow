import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { Config, Plan, State } from '../../core/contracts/schemas.js';
import { assertUnprotected, confinedPath } from '../../core/policy/paths.js';
import { assertBinding } from '../../core/state/approval.js';
import { scopesOverlap } from '../../core/policy/scopes.js';
import { assertConsistent } from '../../core/workflow/transitions.js';
import { runCheck } from '../checks/run-check.js';
import { runProcess } from '../process/runner.js';
import * as repository from './repository.js';
import { createWorkerWorktree, inspectWorkerWorktree } from './worktrees.js';
import type { WorkerWorktree } from './worktrees.js';

type Evidence = State['evidence'][number];
type Stop = { reason: 'scope' | 'blocked'; detail: string };

export interface WorkerCommit {
  taskId: string;
  commit: string;
  lease: WorkerWorktree;
  evidence: Evidence[];
}

export interface IntegrationCheckpoint {
  schemaVersion: 1;
  planId: string;
  baseCommit: string;
  featureBranch: string;
  workers: { taskId: string; commit: string }[];
  lease: WorkerWorktree;
  integrated: { taskId: string; commit: string }[];
  checks: Evidence[];
  status: 'integrating' | 'ready' | 'complete' | 'blocked';
  finalHead: string | null;
  stop: Stop | null;
}

export interface IntegrationPorts {
  save(checkpoint: IntegrationCheckpoint): Promise<void>;
  now(): string;
  signal: AbortSignal;
}

async function git(root: string, args: readonly string[]): Promise<void> {
  const result = await runProcess({ executable: 'git', args, cwd: root, timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
  if (result.reason !== 'exit' || result.exitCode !== 0) throw new Error(`git ${args[0] ?? ''} failed`);
}

async function trackedAtBase(root: string, file: string): Promise<boolean> {
  const result = await runProcess({ executable: 'git', args: ['ls-files', '--error-unmatch', '--', file], cwd: root,
    timeoutMs: 10_000, maxOutputBytes: 64 * 1024, env: { GIT_LITERAL_PATHSPECS: '1' } });
  if (result.reason !== 'exit') throw new Error('Could not inspect tracked paths before fast-forward');
  return result.exitCode === 0;
}

async function exists(file: string): Promise<boolean> {
  try { await lstat(file); return true; }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

function task(plan: Plan, id: string): Plan['tasks'][number] {
  const found = plan.tasks.find(item => item.id === id);
  if (!found) throw new Error(`Unknown integration task ${id}`);
  return found;
}

async function primaryUnchanged(checkpoint: IntegrationCheckpoint): Promise<boolean> {
  const root = checkpoint.lease.primaryRoot;
  return await repository.branch(root) === checkpoint.featureBranch
    && await repository.head(root) === checkpoint.baseCommit
    && (await repository.changes(root)).length === 0;
}

async function checkCommitPaths(root: string, base: string, tip: string, owns: readonly string[]): Promise<void> {
  const paths = await repository.changedPaths(root, base, tip);
  if (paths.length === 0) throw new Error('Empty integration commit');
  for (const file of paths) {
    if (!owns.some(entry => file === entry || file.startsWith(`${entry}/`))) throw new Error(`Out-of-scope commit path: ${file}`);
    assertUnprotected(file);
    await confinedPath(root, file);
  }
}

async function validateWorkers(state: State, plan: Plan, config: Config, workers: readonly WorkerCommit[]): Promise<WorkerCommit[]> {
  assertConsistent(state, plan);
  if (state.status !== 'approved' && state.status !== 'running') throw new Error('Integration requires an approved or running plan');
  assertBinding(state, plan, config, state.expectedHead);
  if (workers.length < 1 || workers.length > config.execution.maxParallel) throw new Error('Invalid integration wave size');
  if (new Set(workers.map(item => item.taskId)).size !== workers.length) throw new Error('Duplicate integration task');
  const ordered = [...workers].sort((a, b) => plan.tasks.findIndex(item => item.id === a.taskId)
    - plan.tasks.findIndex(item => item.id === b.taskId));
  if (ordered.length > 1 && ordered.some(worker => task(plan, worker.taskId).risk === 'sensitive')) {
    throw new Error('Sensitive tasks need an isolated integration wave');
  }
  for (let index = 0; index < ordered.length; index += 1) {
    const worker = ordered[index]!;
    const item = task(plan, worker.taskId);
    const progress = state.tasks.find(value => value.id === worker.taskId);
    if (!progress || progress.status !== 'pending' || progress.attempts >= config.execution.maxAttemptsPerTask
      || item.dependsOn.some(id => state.tasks.find(value => value.id === id)?.status !== 'verified')) {
      throw new Error(`Task ${worker.taskId} is not eligible for integration`);
    }
    if (!['implement', 'docs', 'experiment'].includes(item.kind)) throw new Error('Task kind cannot be integrated from a worker');
    if (ordered.slice(0, index).some(other => scopesOverlap(item.owns, task(plan, other.taskId).owns))) {
      throw new Error('Overlapping worker scopes');
    }
    const lease = worker.lease;
    if (lease.runId !== plan.id || lease.taskId !== worker.taskId || lease.baseCommit !== state.expectedHead
      || lease.featureHead !== state.expectedHead || lease.primaryRoot !== ordered[0]?.lease.primaryRoot
      || lease.featureBranch !== ordered[0]?.lease.featureBranch) throw new Error('Worker lease does not match the wave');
    const observed = await inspectWorkerWorktree(lease);
    if (observed.head !== worker.commit || !observed.detached || !observed.clean) throw new Error('Worker worktree changed after verification');
    const commit = await repository.observe(lease.worktreePath);
    if (commit.parent !== state.expectedHead || commit.trailer?.planId !== plan.id || commit.trailer.taskId !== worker.taskId) {
      throw new Error('Worker commit does not match its Flow task');
    }
    await checkCommitPaths(lease.worktreePath, state.expectedHead, worker.commit, item.owns);
    for (const checkId of item.checks) {
      const check = config.checks[checkId];
      if (check === undefined) throw new Error(`Unknown check ${checkId}`);
      if (!('executable' in check)) continue;
      if (!worker.evidence.some(record => record.taskId === worker.taskId && record.checkId === checkId
        && record.commit === state.expectedHead && record.outcome === 'pass')) {
        throw new Error(`Missing passing worker check ${checkId}`);
      }
    }
  }
  if (config.branches.protected.includes(ordered[0]!.lease.featureBranch)) throw new Error('Feature branch is protected');
  return ordered;
}

function expectedHead(checkpoint: IntegrationCheckpoint): string {
  return checkpoint.integrated.at(-1)?.commit ?? checkpoint.baseCommit;
}

async function recordPick(checkpoint: IntegrationCheckpoint, worker: WorkerCommit, plan: Plan, ports: IntegrationPorts): Promise<void> {
  const observed = await inspectWorkerWorktree(checkpoint.lease);
  const commit = await repository.observe(checkpoint.lease.worktreePath);
  if (!observed.detached || !observed.clean || commit.parent !== expectedHead(checkpoint)
    || commit.trailer?.planId !== plan.id || commit.trailer.taskId !== worker.taskId) {
    throw new Error('Integration worktree advanced unexpectedly');
  }
  await checkCommitPaths(checkpoint.lease.worktreePath, commit.parent, commit.head, task(plan, worker.taskId).owns);
  checkpoint.integrated.push({ taskId: worker.taskId, commit: commit.head });
  await ports.save(checkpoint);
}

async function block(checkpoint: IntegrationCheckpoint, reason: Stop['reason'], detail: string, ports: IntegrationPorts): Promise<IntegrationCheckpoint> {
  checkpoint.status = 'blocked';
  checkpoint.stop = { reason, detail };
  await ports.save(checkpoint);
  return checkpoint;
}

// Every worker commit must be a clean, single-parent Flow commit from the same
// wave base. Cherry-picks and checks stay outside the user's feature checkout.
export async function prepareIntegration(
  state: State, plan: Plan, config: Config, workers: readonly WorkerCommit[], ports: IntegrationPorts,
  resume?: IntegrationCheckpoint,
): Promise<IntegrationCheckpoint> {
  const ordered = await validateWorkers(state, plan, config, workers);
  let checkpoint: IntegrationCheckpoint;
  if (resume === undefined) {
    const lease = await createWorkerWorktree(ordered[0]!.lease.primaryRoot, state.expectedHead, state.expectedHead, plan.id, 'integration',
      config.execution.worktreeLinks);
    checkpoint = { schemaVersion: 1, planId: plan.id, baseCommit: state.expectedHead,
      featureBranch: lease.featureBranch, workers: ordered.map(({ taskId, commit }) => ({ taskId, commit })),
      lease, integrated: [], checks: [], status: 'integrating', finalHead: null, stop: null };
    await ports.save(checkpoint);
  } else {
    checkpoint = structuredClone(resume);
    if (checkpoint.status !== 'integrating' || checkpoint.planId !== plan.id || checkpoint.baseCommit !== state.expectedHead
      || checkpoint.lease.runId !== plan.id || checkpoint.lease.taskId !== 'integration'
      || checkpoint.lease.baseCommit !== state.expectedHead || checkpoint.lease.featureHead !== state.expectedHead
      || checkpoint.lease.primaryRoot !== ordered[0]!.lease.primaryRoot
      || checkpoint.lease.featureBranch !== ordered[0]!.lease.featureBranch
      || checkpoint.integrated.length > ordered.length || checkpoint.finalHead !== null || checkpoint.stop !== null
      || checkpoint.integrated.some((entry, index) => entry.taskId !== ordered[index]?.taskId)
      || JSON.stringify(checkpoint.workers) !== JSON.stringify(ordered.map(({ taskId, commit }) => ({ taskId, commit })))) {
      throw new Error('Integration checkpoint does not match the approved wave');
    }
    const observed = await inspectWorkerWorktree(checkpoint.lease);
    const savedHead = expectedHead(checkpoint);
    if (!observed.detached || !observed.clean || (observed.head !== savedHead
      && checkpoint.integrated.length >= ordered.length)) {
      throw new Error('Integration worktree does not match the saved checkpoint');
    }
    // Checks that were saved before a crash are rerun before a ready gate.
    checkpoint.checks = [];
    await ports.save(checkpoint);
  }
  if (!await primaryUnchanged(checkpoint)) throw new Error('Primary checkout moved during integration');

  for (const worker of ordered.slice(checkpoint.integrated.length)) {
    const observed = await inspectWorkerWorktree(checkpoint.lease);
    if (!observed.detached || !observed.clean) return block(checkpoint, 'scope', 'Integration worktree changed or conflicted', ports);
    if (observed.head !== expectedHead(checkpoint)) {
      // Crash after cherry-pick but before checkpoint: validate and record once.
      await recordPick(checkpoint, worker, plan, ports);
      continue;
    }
    try { await git(checkpoint.lease.worktreePath, ['cherry-pick', worker.commit]); }
    catch { return block(checkpoint, 'blocked', `Cherry-pick failed for ${worker.taskId}; integration worktree retained`, ports); }
    await recordPick(checkpoint, worker, plan, ports);
    if (!await primaryUnchanged(checkpoint)) throw new Error('Primary checkout moved during integration');
  }

  const finalHead = expectedHead(checkpoint);
  const checkIds = [...new Set(ordered.flatMap(worker => task(plan, worker.taskId).checks))];
  for (const checkId of checkIds) {
    const check = config.checks[checkId];
    if (check === undefined) throw new Error(`Unknown check ${checkId}`);
    if (!('executable' in check) || checkpoint.checks.some(record => record.checkId === checkId)) continue;
    const record = (await runCheck({ root: checkpoint.lease.worktreePath, checkId, check, taskId: null,
      commit: finalHead, now: ports.now, signal: ports.signal })).record;
    checkpoint.checks.push(record);
    await ports.save(checkpoint);
    if (record.outcome !== 'pass') return block(checkpoint, 'blocked', `Integration check ${checkId} ${record.outcome}`, ports);
    if (!(await inspectWorkerWorktree(checkpoint.lease)).clean) {
      return block(checkpoint, 'scope', `Integration check ${checkId} changed the worktree`, ports);
    }
  }
  if (!await primaryUnchanged(checkpoint)) throw new Error('Primary checkout moved during integration');
  checkpoint.finalHead = finalHead;
  checkpoint.status = 'ready';
  await ports.save(checkpoint);
  return checkpoint;
}

// A saved ready checkpoint permits recovery after Git advanced the branch but
// before the completed checkpoint was persisted. No cherry-pick is repeated.
export async function fastForwardIntegration(
  state: State, plan: Plan, config: Config, checkpoint: IntegrationCheckpoint, ports: IntegrationPorts,
): Promise<IntegrationCheckpoint> {
  const current = structuredClone(checkpoint);
  if (current.status !== 'ready' || current.finalHead === null) throw new Error('Integration is not ready');
  assertConsistent(state, plan);
  assertBinding(state, plan, config, current.baseCommit);
  if (current.planId !== plan.id || current.baseCommit !== state.expectedHead
    || current.lease.runId !== plan.id || current.lease.taskId !== 'integration'
    || current.lease.baseCommit !== current.baseCommit || current.lease.featureHead !== current.baseCommit
    || current.lease.featureBranch !== current.featureBranch || config.branches.protected.includes(current.featureBranch)
    || current.workers.length === 0 || current.integrated.length !== current.workers.length
    || current.integrated.at(-1)?.commit !== current.finalHead
    || current.workers.some((worker, index) => worker.taskId !== current.integrated[index]?.taskId)
    || current.checks.some(record => record.outcome !== 'pass' || record.commit !== current.finalHead)
    || [...new Set(current.workers.flatMap(worker => task(plan, worker.taskId).checks))]
      .some(id => 'executable' in (config.checks[id] ?? {}) && !current.checks.some(record => record.checkId === id
        && record.taskId === null && record.outcome === 'pass' && record.commit === current.finalHead))) {
    throw new Error('Ready integration checkpoint does not match approval');
  }
  const observed = await inspectWorkerWorktree(current.lease);
  if (observed.head !== current.finalHead || !observed.detached || !observed.clean) throw new Error('Integration worktree changed before fast-forward');
  const root = current.lease.primaryRoot;
  await git(root, ['merge-base', '--is-ancestor', current.baseCommit, current.finalHead]);
  if (await repository.branch(root) !== current.featureBranch || (await repository.changes(root)).length > 0) {
    throw new Error('Primary checkout changed before fast-forward');
  }
  const featureHead = await repository.head(root);
  if (featureHead === current.baseCommit) {
    // Git's ordinary status omits ignored files. Refuse an ignored file that
    // would be replaced by a newly tracked integration path.
    for (const file of await repository.changedPaths(root, current.baseCommit, current.finalHead)) {
      const owns = current.workers.some(worker => task(plan, worker.taskId).owns.some(entry => file === entry || file.startsWith(`${entry}/`)));
      if (!owns) throw new Error(`Integration contains an out-of-scope path: ${file}`);
      assertUnprotected(file);
      await confinedPath(root, file);
      if (!await trackedAtBase(root, file) && await exists(path.join(root, file))) {
        throw new Error(`Existing ignored or untracked file would be replaced: ${file}`);
      }
    }
    await git(root, ['merge', '--ff-only', current.finalHead]);
  } else if (featureHead !== current.finalHead) {
    throw new Error('Primary HEAD moved before fast-forward');
  }
  if (await repository.head(root) !== current.finalHead || (await repository.changes(root)).length > 0) {
    throw new Error('Fast-forward result needs inspection');
  }
  current.status = 'complete';
  await ports.save(current);
  return current;
}
