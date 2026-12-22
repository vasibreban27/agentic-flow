import { stateSchema } from '../contracts/schemas.js';
import type { Config, JournalEvent, Plan, State, StopReason, TaskProgress } from '../contracts/schemas.js';

type Status = State['status'];
type EventName = JournalEvent['event'];

export interface Observed {
  head: string;
  parent: string | null;
  trailer: { planId: string; taskId: string } | null;
}

function describe(event: EventName, state: State, taskId: string | null): string {
  return `${event} is not allowed while the plan is ${state.status}${taskId === null ? '' : ` (task ${taskId})`}`;
}
function fail(event: EventName, state: State, taskId: string | null, why?: string): never {
  throw new Error(why === undefined ? describe(event, state, taskId) : `${describe(event, state, taskId)}: ${why}`);
}
function requireStatus(event: EventName, state: State, allowed: readonly Status[], taskId: string | null = null): void {
  if (!allowed.includes(state.status)) fail(event, state, taskId);
}
function find(event: EventName, state: State, taskId: string): TaskProgress {
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) fail(event, state, taskId, 'unknown task');
  return task;
}

export function assertConsistent(state: State, plan: Plan): void {
  const ids = plan.tasks.map(task => task.id);
  if (state.tasks.length !== ids.length || state.tasks.some((task, index) => task.id !== ids[index])) {
    throw new Error('Inconsistent state: task progress does not match the plan tasks');
  }
  const active = state.tasks.filter(task => task.status === 'running' || task.status === 'built');
  if (active.length > 1) throw new Error('Inconsistent state: more than one task is running or built');
  if (active.length === 1 && state.status !== 'running') {
    throw new Error(`Inconsistent state: a task is ${active[0]?.status ?? 'active'} while the plan is ${state.status}`);
  }
  if ((state.stop !== null) !== (state.status === 'blocked')) {
    throw new Error('Inconsistent state: a stop reason exists exactly when the plan is blocked');
  }
  if ((state.status === 'draft' || state.status === 'approved')
    && state.tasks.some(task => task.status !== 'pending' || task.attempts !== 0)) {
    throw new Error(`Inconsistent state: a ${state.status} plan has started tasks`);
  }
  if (['built', 'verifying', 'verified', 'complete'].includes(state.status)
    && state.tasks.some(task => task.status !== 'verified')) {
    throw new Error(`Inconsistent state: a ${state.status} plan has unverified tasks`);
  }
  for (const task of state.tasks) {
    if ((task.status === 'verified') !== (task.commit !== null)) {
      throw new Error(`Inconsistent state: task ${task.id} commit does not match its status`);
    }
  }
}

function step(
  state: State, plan: Plan, now: string, event: EventName,
  changes: { status?: Status; tasks?: TaskProgress[]; stop?: State['stop']; expectedHead?: string; reviewFixes?: number },
  taskId: string | null,
): State {
  const status = changes.status ?? state.status;
  const stop = changes.stop === undefined ? state.stop : changes.stop;
  const expectedHead = changes.expectedHead ?? state.expectedHead;
  const next = stateSchema.parse({
    ...state, status, stop, expectedHead, tasks: changes.tasks ?? state.tasks, seq: state.seq + 1,
    ...(changes.reviewFixes === undefined ? {} : { reviewFixes: changes.reviewFixes }),
    lastEvent: {
      seq: state.seq + 1, at: now, event, from: state.status, to: status, taskId,
      stop: stop === null ? null : stop.reason, head: expectedHead,
    },
  });
  assertConsistent(next, plan);
  return next;
}
function withTask(state: State, taskId: string, change: Partial<TaskProgress>): TaskProgress[] {
  return state.tasks.map(task => task.id === taskId ? { ...task, ...change } : { ...task });
}

export function startRun(state: State, plan: Plan, now: string): State {
  requireStatus('start-run', state, ['approved']);
  return step(state, plan, now, 'start-run', { status: 'running' }, null);
}

export function resumeRun(state: State, plan: Plan, options: { approvedRecovery: boolean }, now: string): State {
  requireStatus('resume-run', state, ['blocked']);
  if (state.stop !== null && state.stop.reason !== 'blocked' && !options.approvedRecovery) {
    fail('resume-run', state, state.stop.taskId, `a ${state.stop.reason} stop needs approved recovery`);
  }
  return step(state, plan, now, 'resume-run', { status: 'running', stop: null }, state.stop?.taskId ?? null);
}

export function resumeVerify(state: State, plan: Plan, now: string): State {
  requireStatus('resume-run', state, ['blocked']);
  if (state.stop?.reason !== 'blocked' || state.stop.taskId !== null || state.tasks.some(task => task.status !== 'verified')) {
    fail('resume-run', state, null, 'verification recovery needs a blocked final check and verified tasks');
  }
  return step(state, plan, now, 'resume-run', { status: 'verifying', stop: null }, null);
}

function blockWith(
  state: State, plan: Plan, now: string, input: { reason: StopReason; taskId: string | null; detail: string },
): State {
  const tasks = input.taskId === null ? state.tasks : withTask(state, input.taskId, { status: 'blocked' });
  return step(state, plan, now, 'block', {
    status: 'blocked', tasks, stop: { reason: input.reason, taskId: input.taskId, detail: input.detail },
  }, input.taskId);
}

export function startTask(state: State, plan: Plan, config: Config, taskId: string, now: string): State {
  requireStatus('start-task', state, ['running'], taskId);
  const task = find('start-task', state, taskId);
  if (state.tasks.some(item => item.status === 'running' || item.status === 'built')) {
    fail('start-task', state, taskId, 'another task is running or built');
  }
  if (task.status !== 'pending' && task.status !== 'blocked') fail('start-task', state, taskId, `task is ${task.status}`);
  const planTask = plan.tasks.find(item => item.id === taskId);
  const open = (planTask?.dependsOn ?? []).filter(dep => state.tasks.find(item => item.id === dep)?.status !== 'verified');
  if (open.length) fail('start-task', state, taskId, `dependencies not verified: ${open.join(', ')}`);
  if (task.attempts >= config.execution.maxAttemptsPerTask) {
    return blockWith(state, plan, now, {
      reason: 'limit', taskId, detail: `Task ${taskId} used all ${config.execution.maxAttemptsPerTask} attempts`,
    });
  }
  return step(state, plan, now, 'start-task', {
    tasks: withTask(state, taskId, { status: 'running', attempts: task.attempts + 1 }),
  }, taskId);
}

export function taskBuilt(state: State, plan: Plan, taskId: string, now: string): State {
  requireStatus('task-built', state, ['running'], taskId);
  if (find('task-built', state, taskId).status !== 'running') fail('task-built', state, taskId, 'task is not running');
  return step(state, plan, now, 'task-built', { tasks: withTask(state, taskId, { status: 'built' }) }, taskId);
}

function verify(state: State, plan: Plan, taskId: string, commit: string, now: string, event: EventName): State {
  requireStatus(event, state, ['running'], taskId);
  if (find(event, state, taskId).status !== 'built') fail(event, state, taskId, 'task is not built');
  return step(state, plan, now, event, {
    tasks: withTask(state, taskId, { status: 'verified', commit }), expectedHead: commit,
  }, taskId);
}
export function taskVerified(state: State, plan: Plan, taskId: string, commit: string, now: string): State {
  return verify(state, plan, taskId, commit, now, 'task-verified');
}

// A parallel wave is one durable state event. Its Git commits and worker
// evidence are recorded separately before this transition is applied.
export function integratedWave(
  state: State, plan: Plan, commits: readonly { taskId: string; commit: string }[],
  evidence: readonly State['evidence'][number][], now: string,
): State {
  requireStatus('integrate-wave', state, ['running']);
  if (commits.length < 1 || commits.length > 2 || state.tasks.some(task => task.status === 'running' || task.status === 'built')) {
    fail('integrate-wave', state, null, 'invalid wave');
  }
  const ids = commits.map(item => item.taskId);
  if (new Set(ids).size !== ids.length || ids.some((id, index) => plan.tasks.findIndex(task => task.id === id)
    <= (index === 0 ? -1 : plan.tasks.findIndex(task => task.id === ids[index - 1])))) {
    fail('integrate-wave', state, null, 'commits must follow plan order');
  }
  for (const { taskId } of commits) {
    const progress = find('integrate-wave', state, taskId);
    const task = plan.tasks.find(item => item.id === taskId)!;
    if (progress.status !== 'pending' && progress.status !== 'blocked') fail('integrate-wave', state, taskId, 'task already ran');
    if (task.dependsOn.some(id => state.tasks.find(item => item.id === id)?.status !== 'verified')) {
      fail('integrate-wave', state, taskId, 'dependencies were not verified before dispatch');
    }
  }
  const byId = new Map(commits.map(item => [item.taskId, item.commit]));
  const tasks = state.tasks.map(task => byId.has(task.id)
    ? { ...task, status: 'verified' as const, attempts: task.attempts + 1, commit: byId.get(task.id)! } : task);
  const next = step(state, plan, now, 'integrate-wave', {
    tasks, expectedHead: commits.at(-1)!.commit,
  }, null);
  return stateSchema.parse({ ...next, evidence: [...next.evidence, ...evidence] });
}

export function block(
  state: State, plan: Plan, input: { reason: StopReason; taskId: string | null; detail: string }, now: string,
): State {
  requireStatus('block', state, ['running', 'verifying'], input.taskId);
  if (input.taskId !== null) {
    const status = find('block', state, input.taskId).status;
    if (status !== 'running' && status !== 'built') fail('block', state, input.taskId, `task is ${status}`);
  }
  return blockWith(state, plan, now, input);
}

export function finishBuild(state: State, plan: Plan, now: string): State {
  requireStatus('finish-build', state, ['running']);
  if (state.tasks.some(task => task.status !== 'verified')) fail('finish-build', state, null, 'tasks are not all verified');
  return step(state, plan, now, 'finish-build', { status: 'built' }, null);
}

const allVerified = (state: State): boolean => state.tasks.every(task => task.status === 'verified');
const fixing = (state: State): boolean => state.status === 'running' && allVerified(state) && (state.reviewFixes ?? 0) > 0;

// Starting a fix is a person's decision about the review findings, so it leaves a `decision` stop.
export function startFix(state: State, plan: Plan, now: string): State {
  requireStatus('start-fix', state, ['blocked']);
  if (state.stop?.reason !== 'decision' || state.stop.taskId !== null || !allVerified(state)) {
    fail('start-fix', state, null, 'a fix needs blocking review findings and verified tasks');
  }
  return step(state, plan, now, 'start-fix', { status: 'running', stop: null, reviewFixes: (state.reviewFixes ?? 0) + 1 }, null);
}
export function fixBuilt(state: State, plan: Plan, commit: string, now: string): State {
  if (!fixing(state)) fail('finish-fix', state, null, 'no review fix is running');
  return step(state, plan, now, 'finish-fix', { status: 'built', expectedHead: commit }, null);
}
export function fixStopped(
  state: State, plan: Plan, input: { reason: StopReason; detail: string; counted: boolean }, now: string,
): State {
  if (!fixing(state)) fail('block', state, null, 'no review fix is running');
  return step(state, plan, now, 'block', {
    status: 'blocked', stop: { reason: input.reason, taskId: null, detail: input.detail },
    reviewFixes: (state.reviewFixes ?? 0) - (input.counted ? 0 : 1),
  }, null);
}
export function startVerify(state: State, plan: Plan, now: string): State {
  requireStatus('start-verify', state, ['built']);
  return step(state, plan, now, 'start-verify', { status: 'verifying' }, null);
}
export function verifyPassed(state: State, plan: Plan, now: string): State {
  requireStatus('verify-passed', state, ['verifying']);
  return step(state, plan, now, 'verify-passed', { status: 'verified' }, null);
}
export function complete(state: State, plan: Plan, now: string): State {
  requireStatus('complete', state, ['verified']);
  return step(state, plan, now, 'complete', { status: 'complete' }, null);
}

// maxAttempts defaults to the configuration maximum (2); callers with a stricter config pass it.
export function nextTask(state: State, plan: Plan, maxAttempts = 2): string | null {
  for (const planTask of plan.tasks) {
    const task = state.tasks.find(item => item.id === planTask.id);
    if (!task) continue;
    const startable = task.status === 'pending' || (task.status === 'blocked' && task.attempts < maxAttempts);
    if (startable && planTask.dependsOn.every(dep => state.tasks.find(item => item.id === dep)?.status === 'verified')) {
      return task.id;
    }
  }
  return null;
}

export function reconcile(state: State, plan: Plan, observed: Observed, now: string): State {
  if (observed.head === state.expectedHead) return state;
  const built = state.tasks.filter(task => task.status === 'built');
  const only = built.length === 1 ? built[0] : undefined;
  if (only !== undefined && observed.parent === state.expectedHead && observed.trailer !== null
    && observed.trailer.planId === plan.id && observed.trailer.planId === state.planId
    && observed.trailer.taskId === only.id) {
    return verify(state, plan, only.id, observed.head, now, 'reconcile');
  }
  // The same crash window for a review fix, which belongs to no plan task.
  if (fixing(state) && observed.parent === state.expectedHead
    && observed.trailer?.planId === plan.id && observed.trailer.taskId === 'review-fix') {
    return step(state, plan, now, 'reconcile', { status: 'built', expectedHead: observed.head }, null);
  }
  throw new Error(`HEAD moved outside Flow (expected ${state.expectedHead}, found ${observed.head}); inspect the branch and re-approve`);
}
