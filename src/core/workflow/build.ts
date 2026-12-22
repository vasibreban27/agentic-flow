import type { Config, Plan, State, StopReason } from '../contracts/schemas.js';
import { executeTask } from './execute-task.js';
import type { TaskPorts } from './execute-task.js';
import { block, finishBuild, nextTask, resumeRun, startRun, startTask, taskBuilt, taskVerified } from './transitions.js';

type PlanTask = Plan['tasks'][number];

export interface BuildPorts extends TaskPorts {
  save(state: State): Promise<void>;
  now(): string;
  // Provider calls already spent on this plan (planning and review included).
  spentCalls?(): Promise<number>;
  monotonicMs?(): number;
  // True when the only changes are the ones Flow recorded after this task's failed check.
  keptFailedChanges?(): Promise<boolean>;
}

const buildableKinds: ReadonlySet<PlanTask['kind']> = new Set<PlanTask['kind']>(['implement', 'docs', 'experiment']);
const detailLimit = 8192;

export function cap(text: string): string {
  return text.length > detailLimit ? `${text.slice(0, detailLimit - 3)}...` : text;
}

// Shared by every command that lets a worker write in the primary checkout.
export async function assertCheckout(config: Config, ports: Pick<BuildPorts, 'git'>, kept?: () => Promise<boolean>): Promise<void> {
  const branch = await ports.git.branch();
  if (branch === null) throw new Error('Build needs a checked-out branch, not a detached HEAD');
  if (config.branches.protected.includes(branch)) throw new Error(`Build refuses the protected branch ${branch}`);
  const dirty = await ports.git.changes();
  if (dirty.length > 0 && !(await kept?.() ?? false)) {
    throw new Error(`Build needs a clean working tree; found ${dirty.length} changed path(s)`);
  }
}

async function assertPreconditions(state: State, plan: Plan, config: Config, ports: BuildPorts, resume: boolean): Promise<void> {
  if (!resume && state.status !== 'approved') {
    throw new Error(`Build starts only from an approved plan (plan is ${state.status}); use flow resume to continue`);
  }
  if (resume && state.status !== 'approved' && state.status !== 'running' && state.status !== 'blocked') {
    throw new Error(`Cannot resume build from ${state.status}`);
  }
  if (resume && state.status === 'blocked' && state.stop?.reason !== 'blocked') {
    throw new Error(`A ${state.stop?.reason ?? 'unknown'} stop needs a reviewed recovery; no task was resumed`);
  }
  if (resume && state.tasks.some(task => task.status !== 'verified' && task.attempts >= config.execution.maxAttemptsPerTask)) {
    throw new Error('Task attempt limit reached; no task was resumed');
  }
  const unsupported = plan.tasks.filter(task => !buildableKinds.has(task.kind));
  if (unsupported.length > 0) {
    throw new Error(`Build cannot run ${unsupported.map(task => `${task.id} (${task.kind})`).join(', ')}; only implement, docs and experiment tasks are supported`);
  }
  await assertCheckout(config, ports, resume && state.status === 'blocked' ? ports.keptFailedChanges : undefined);
  if (await ports.git.head() !== (resume ? state.expectedHead : plan.baseCommit)) {
    throw new Error(resume ? 'HEAD does not match the checkpoint' : 'HEAD is not the plan base commit; create a new draft');
  }
}

export async function runBuild(state: State, plan: Plan, config: Config, ports: BuildPorts, resume = false): Promise<State> {
  await assertPreconditions(state, plan, config, ports, resume);
  const clock = ports.monotonicMs ?? (() => performance.now());
  const deadline = clock() + config.execution.maxRunMinutes * 60_000;
  const taskPorts = { ...ports, remainingMs: () => deadline - clock() };
  let current = state;
  if (current.status === 'approved') {
    current = startRun(current, plan, ports.now());
    await ports.save(current);
  } else if (current.status === 'blocked') {
    current = resumeRun(current, plan, { approvedRecovery: false }, ports.now());
    await ports.save(current);
  } else {
    const active = current.tasks.find(task => task.status === 'running' || task.status === 'built');
    if (active?.status === 'built') {
      throw new Error(`Task ${active.id} was built but has no matching Flow commit; inspect the worktree before recovery`);
    }
    if (active?.status === 'running') {
      current = block(current, plan, { reason: 'blocked', taskId: active.id, detail: 'Interrupted before the task was verified; retrying the unverified task' }, ports.now());
      await ports.save(current);
      current = resumeRun(current, plan, { approvedRecovery: false }, ports.now());
      await ports.save(current);
    }
  }

  const stop = async (reason: StopReason, taskId: string | null, detail: string): Promise<State> => {
    current = block(current, plan, { reason, taskId, detail: cap(detail) }, ports.now());
    await ports.save(current);
    return current;
  };

  for (;;) {
    const taskId = nextTask(current, plan, config.execution.maxAttemptsPerTask);
    if (taskId === null) break;
    const task = plan.tasks.find(item => item.id === taskId);
    if (task === undefined) throw new Error(`Unknown task ${taskId}`);

    const attempts = current.tasks.reduce((total, item) => total + item.attempts, 0);
    const spent = Math.max(attempts, await ports.spentCalls?.() ?? 0);
    if (spent >= config.execution.maxAgentCalls) {
      return stop('limit', null, `Agent call limit reached (${spent} of ${config.execution.maxAgentCalls}); verified commits are kept, create a new plan for the rest`);
    }
    // A time stop is resumable: each build or resume gets its own window.
    if (taskPorts.remainingMs() <= 0) {
      return stop('blocked', null, `Run time limit reached (${config.execution.maxRunMinutes} min); flow resume starts a new window`);
    }
    const headBefore = await ports.git.head();
    const branchBefore = await ports.git.branch();
    current = startTask(current, plan, config, taskId, ports.now());
    await ports.save(current);
    if (current.status === 'blocked') return current;

    const outcome = await executeTask(current, plan, config, task, taskPorts, { head: headBefore, branch: branchBefore }, {
      built: async () => {
        current = taskBuilt(current, plan, taskId, ports.now());
        await ports.save(current);
      },
      evidence: async record => {
        current = { ...current, evidence: [...current.evidence, record] };
        await ports.save(current);
      },
    });
    if (outcome.stop !== undefined) return stop(outcome.stop.reason, taskId, outcome.stop.detail);
    current = taskVerified(current, plan, taskId, outcome.commit, ports.now());
    await ports.save(current);
  }

  if (current.tasks.some(item => item.status !== 'verified')) {
    throw new Error('Build ended with unverified tasks and no stop reason');
  }
  current = finishBuild(current, plan, ports.now());
  await ports.save(current);
  return current;
}
