import type { ProviderAdapter } from '../../core/contracts/adapter.js';
import type { Config, Plan, State } from '../../core/contracts/schemas.js';
import { assertUnprotected, confinedPath } from '../../core/policy/paths.js';
import { assertBinding } from '../../core/state/approval.js';
import { executeTask } from '../../core/workflow/execute-task.js';
import type { TaskOutcome } from '../../core/workflow/execute-task.js';
import { assertConsistent } from '../../core/workflow/transitions.js';
import { runCheck } from '../checks/run-check.js';
import * as repository from './repository.js';
import { inspectWorkerWorktree, withoutLinks } from './worktrees.js';
import type { WorkerWorktree } from './worktrees.js';

type PlanTask = Plan['tasks'][number];
type Evidence = State['evidence'][number];

export interface IsolatedTaskPorts {
  adapter: ProviderAdapter;
  bindings(): Promise<{ planHash: string; configHash: string }>;
  compose(task: PlanTask, state: State, root: string): Promise<string>;
  now(): string;
  signal: AbortSignal;
}

async function primaryUnchanged(lease: WorkerWorktree): Promise<boolean> {
  return await repository.head(lease.primaryRoot) === lease.featureHead
    && await repository.branch(lease.primaryRoot) === lease.featureBranch
    && (await repository.changes(lease.primaryRoot)).length === 0;
}

// Runs exactly one approved task in an already recorded Flow worktree. It does
// not move the feature branch or save shared state: integration owns those steps.
export async function runIsolatedTask(
  lease: WorkerWorktree, state: State, plan: Plan, config: Config, taskId: string, ports: IsolatedTaskPorts,
): Promise<{ outcome: TaskOutcome; evidence: Evidence[] }> {
  assertConsistent(state, plan);
  if (state.status !== 'approved' && state.status !== 'running') throw new Error('Isolated task requires an approved or running plan');
  assertBinding(state, plan, config, lease.featureHead);
  const bindings = await ports.bindings();
  if (bindings.planHash !== state.planHash || bindings.configHash !== state.configHash) throw new Error('Stored binding changed');
  const task = plan.tasks.find(item => item.id === taskId);
  const progress = state.tasks.find(item => item.id === taskId);
  if (!task || !progress || progress.status !== 'pending' || progress.attempts >= config.execution.maxAttemptsPerTask
    || task.dependsOn.some(id => state.tasks.find(item => item.id === id)?.status !== 'verified')) {
    throw new Error('Task is not eligible at this checkpoint');
  }
  if (!['implement', 'docs', 'experiment'].includes(task.kind)) throw new Error('Task kind cannot run in a write worktree');
  if (lease.runId !== plan.id || lease.taskId !== taskId || lease.baseCommit !== state.expectedHead
    || lease.featureHead !== state.expectedHead) throw new Error('Worktree lease does not match the checkpoint');
  if (config.branches.protected.includes(lease.featureBranch)) throw new Error('Feature branch is protected');
  if (!await primaryUnchanged(lease)) throw new Error('Primary checkout changed before dispatch');
  const before = await inspectWorkerWorktree(lease);
  if (before.head !== lease.baseCommit || !before.detached || !before.pristine) throw new Error('Worktree changed before dispatch');

  const evidence: Evidence[] = [];
  const root = lease.worktreePath;
  const outcome = await executeTask(state, plan, config, task, {
    git: {
      head: () => repository.head(root), branch: () => repository.branch(root),
      changes: async () => withoutLinks(lease, await repository.changes(root)), commit: (paths, message) => repository.commit(root, paths, message),
    },
    adapter: ports.adapter, root,
    runCheck: async (checkId, check, id, commit) => (await runCheck({
      root, checkId, check, taskId: id, commit, now: ports.now, signal: ports.signal,
    })).record,
    bindings: ports.bindings,
    isConfined: file => repository.isCommittable(root, file),
    compose: (item, current) => ports.compose(item, current, root), signal: ports.signal,
  }, { head: before.head, branch: null }, {
    built: async () => {}, evidence: async record => { evidence.push(record); },
  });
  if (!await primaryUnchanged(lease)) {
    return { outcome: { stop: { reason: 'scope', detail: 'Primary checkout changed during isolated task' } }, evidence };
  }
  if (outcome.commit !== undefined) {
    const after = await inspectWorkerWorktree(lease);
    if (after.head !== outcome.commit || !after.detached || !after.clean) {
      return { outcome: { stop: { reason: 'scope', detail: 'Worktree changed after task commit' } }, evidence };
    }
    const paths = await repository.changedPaths(root, before.head, outcome.commit);
    for (const file of paths) {
      if (!task.owns.some(entry => file === entry || file.startsWith(`${entry}/`))) {
        return { outcome: { stop: { reason: 'scope', detail: `${file} was committed outside task scope` } }, evidence };
      }
      try { assertUnprotected(file); await confinedPath(root, file); }
      catch { return { outcome: { stop: { reason: 'scope', detail: `${file} is protected or escapes the worktree` } }, evidence }; }
    }
  }
  return { outcome, evidence };
}
