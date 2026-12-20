import { z } from 'zod';
import type { ProviderAdapter } from '../contracts/adapter.js';
import { executeValidated } from '../contracts/execute.js';
import { taskReportSchema } from '../contracts/schemas.js';
import type { Check, Config, Plan, State, StopReason, evidenceRecordSchema } from '../contracts/schemas.js';
import { assertUnprotected } from '../policy/paths.js';
import { block, finishBuild, nextTask, resumeRun, startRun, startTask, taskBuilt, taskVerified } from './transitions.js';

type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;
type PlanTask = Plan['tasks'][number];

export interface BuildPorts {
  git: {
    head(): Promise<string>;
    branch(): Promise<string | null>;
    changes(): Promise<string[]>;
    commit(paths: string[], message: string): Promise<string>;
  };
  adapter: ProviderAdapter;
  root: string;
  runCheck(checkId: string, check: Check, taskId: string, commit: string): Promise<EvidenceRecord>;
  // Re-reads the stored plan and config and returns their current hashes.
  bindings(): Promise<{ planHash: string; configHash: string }>;
  // confinedPath without throwing: false for symlinks, escapes and unsafe spellings.
  isConfined(path: string): Promise<boolean>;
  // Builds the worker prompt for a task (roles, skills, discovery, excerpts); no model call.
  compose(task: PlanTask, state: State): Promise<string>;
  save(state: State): Promise<void>;
  now(): string;
  signal: AbortSignal;
}

const buildableKinds: ReadonlySet<PlanTask['kind']> = new Set<PlanTask['kind']>(['implement', 'docs', 'experiment']);
const detailLimit = 8192;

function cap(text: string): string {
  return text.length > detailLimit ? `${text.slice(0, detailLimit - 3)}...` : text;
}
function owned(file: string, owns: readonly string[]): boolean {
  return owns.some(entry => file === entry || file.startsWith(`${entry}/`));
}
function protectedPath(file: string): boolean {
  try { assertUnprotected(file); return false; } catch { return true; }
}
function message(plan: Plan, task: PlanTask): string {
  const title = task.title.replace(/\s+/g, ' ').trim();
  return `flow(${plan.id}/${task.id}): ${title}\n\nFlow-Plan: ${plan.id}\nFlow-Task: ${task.id}`;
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
  const branch = await ports.git.branch();
  if (branch === null) throw new Error('Build needs a checked-out branch, not a detached HEAD');
  if (config.branches.protected.includes(branch)) throw new Error(`Build refuses the protected branch ${branch}`);
  const dirty = await ports.git.changes();
  if (dirty.length > 0) throw new Error(`Build needs a clean working tree; found ${dirty.length} changed path(s)`);
  if (await ports.git.head() !== (resume ? state.expectedHead : plan.baseCommit)) {
    throw new Error(resume ? 'HEAD does not match the checkpoint' : 'HEAD is not the plan base commit; create a new draft');
  }
}

export async function runBuild(state: State, plan: Plan, config: Config, ports: BuildPorts, resume = false): Promise<State> {
  await assertPreconditions(state, plan, config, ports, resume);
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

  const stop = async (reason: StopReason, taskId: string, detail: string): Promise<State> => {
    current = block(current, plan, { reason, taskId, detail: cap(detail) }, ports.now());
    await ports.save(current);
    return current;
  };

  for (;;) {
    const taskId = nextTask(current, plan, config.execution.maxAttemptsPerTask);
    if (taskId === null) break;
    const task = plan.tasks.find(item => item.id === taskId);
    if (task === undefined) throw new Error(`Unknown task ${taskId}`);

    const headBefore = await ports.git.head();
    const branchBefore = await ports.git.branch();
    current = startTask(current, plan, config, taskId, ports.now());
    await ports.save(current);
    if (current.status === 'blocked') return current;

    const result = await executeValidated(ports.adapter, {
      runId: plan.id, taskId, role: task.role, tier: task.tier, cwd: ports.root, prompt: await ports.compose(task, current),
      outputSchema: z.toJSONSchema(taskReportSchema, { target: 'draft-7' }) as Record<string, unknown>, access: 'workspace-write',
      timeoutMs: config.execution.taskTimeoutMinutes * 60_000, allowedMcpServers: [],
    }, taskReportSchema, ports.signal);
    if (result.status !== 'ok') {
      return stop('blocked', taskId, `Provider call ${result.status}${result.errorCode ? ` (${result.errorCode})` : ''}`);
    }
    const report = taskReportSchema.parse(result.output);
    if (report.taskId !== taskId) return stop('blocked', taskId, `Task report is for ${report.taskId}, expected ${taskId}`);
    if (report.outcome !== 'done') {
      return stop(report.stopReason ?? 'blocked', taskId, `Task reported ${report.outcome}: ${report.summary}`);
    }

    // The report's filesClaimed is never trusted; Git decides what changed.
    const violations: string[] = [];
    if (await ports.git.head() !== headBefore) violations.push('HEAD moved during the task (a commit was made)');
    if (await ports.git.branch() !== branchBefore) violations.push('the checked-out branch changed during the task');
    const bound = await ports.bindings();
    if (bound.planHash !== state.planHash || bound.configHash !== state.configHash) {
      violations.push('the Flow plan or configuration changed during the task');
    }
    const changed = await ports.git.changes();
    for (const file of changed) {
      if (!owned(file, task.owns)) violations.push(`${file} is not owned by the task`);
      else if (protectedPath(file)) violations.push(`${file} is a protected path`);
      else if (!await ports.isConfined(file)) violations.push(`${file} is a symlink or escapes the repository`);
    }
    if (violations.length > 0) return stop('scope', taskId, `Scope violation: ${violations.join('; ')}`);
    if (changed.length === 0) return stop('blocked', taskId, 'Task produced no changes');

    current = taskBuilt(current, plan, taskId, ports.now());
    await ports.save(current);

    for (const checkId of task.checks) {
      const check = Object.hasOwn(config.checks, checkId) ? config.checks[checkId] : undefined;
      if (check === undefined) return stop('blocked', taskId, `Unknown check ${checkId}`);
      // Manual checks are attested and evaluated later, in verify.
      if (!('executable' in check)) continue;
      const record = await ports.runCheck(checkId, check, taskId, await ports.git.head());
      current = { ...current, evidence: [...current.evidence, record] };
      await ports.save(current);
      if (record.outcome !== 'pass') return stop('blocked', taskId, `Check ${checkId} ${record.outcome}`);
    }

    // Checks are project code too: rescan, so a check that writes outside the task's scope
    // (a metric file, build output) blocks here instead of leaking into the next task.
    const afterChecks: string[] = [];
    if (await ports.git.head() !== headBefore) afterChecks.push('HEAD moved while checks ran');
    if (await ports.git.branch() !== branchBefore) afterChecks.push('the checked-out branch changed while checks ran');
    const toCommit = await ports.git.changes();
    for (const file of toCommit) {
      if (!owned(file, task.owns)) afterChecks.push(`${file} was changed by a check and is not owned by the task`);
      else if (protectedPath(file)) afterChecks.push(`${file} is a protected path`);
      else if (!await ports.isConfined(file)) afterChecks.push(`${file} is a symlink or escapes the repository`);
    }
    if (afterChecks.length > 0) {
      return stop('scope', taskId, `Scope violation after checks: ${afterChecks.join('; ')}; ignore check outputs in Git or own them`);
    }

    let commit: string;
    try {
      commit = await ports.git.commit(toCommit, message(plan, task));
    } catch (error) {
      return stop('blocked', taskId, `Commit failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    current = taskVerified(current, plan, taskId, commit, ports.now());
    await ports.save(current);
  }

  if (current.tasks.some(item => item.status !== 'verified')) {
    throw new Error('Build ended with unverified tasks and no stop reason');
  }
  current = finishBuild(current, plan, ports.now());
  await ports.save(current);
  return current;
}
