import { z } from 'zod';
import type { ProviderAdapter } from '../contracts/adapter.js';
import { executeValidated } from '../contracts/execute.js';
import { taskReportSchema } from '../contracts/schemas.js';
import type { Check, Config, Plan, State, StopReason, evidenceRecordSchema } from '../contracts/schemas.js';
import { taskGrants } from '../policy/mcp.js';
import { assertUnprotected } from '../policy/paths.js';

type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;
type PlanTask = Plan['tasks'][number];

export interface TaskPorts {
  git: {
    head(): Promise<string>;
    branch(): Promise<string | null>;
    changes(): Promise<string[]>;
    commit(paths: string[], message: string): Promise<string>;
  };
  adapter: ProviderAdapter;
  root: string;
  runCheck(checkId: string, check: Check, taskId: string, commit: string): Promise<EvidenceRecord>;
  bindings(): Promise<{ planHash: string; configHash: string }>;
  isConfined(path: string): Promise<boolean>;
  compose(task: PlanTask, state: State): Promise<string>;
  signal: AbortSignal;
  // Time left in the run window; caps the provider call below its own timeout.
  remainingMs?(): number;
}

export interface TaskHooks {
  built(): Promise<void>;
  evidence(record: EvidenceRecord): Promise<void>;
}

export type TaskOutcome = { commit: string; stop?: never } | { commit?: never; stop: { reason: StopReason; detail: string } };

export function owned(file: string, owns: readonly string[]): boolean {
  return owns.some(entry => file === entry || file.startsWith(`${entry}/`));
}
function protectedPath(file: string): boolean {
  try { assertUnprotected(file); return false; } catch { return true; }
}
function message(plan: Plan, task: PlanTask): string {
  const title = task.title.replace(/\s+/g, ' ').trim();
  return `flow(${plan.id}/${task.id}): ${title}\n\nFlow-Plan: ${plan.id}\nFlow-Task: ${task.id}`;
}

// One worker invocation and its deterministic checks, independent of where the
// Git checkout lives. The caller owns state transitions and integration.
export async function executeTask(
  state: State, plan: Plan, config: Config, task: PlanTask, ports: TaskPorts,
  before: { head: string; branch: string | null }, hooks: TaskHooks,
): Promise<TaskOutcome> {
  const stop = (reason: StopReason, detail: string): TaskOutcome => ({ stop: { reason, detail } });
  const result = await executeValidated(ports.adapter, {
    runId: plan.id, taskId: task.id, role: task.role, tier: task.tier, cwd: ports.root,
    prompt: await ports.compose(task, state),
    outputSchema: z.toJSONSchema(taskReportSchema, { target: 'draft-7' }) as Record<string, unknown>,
    access: 'workspace-write',
    timeoutMs: Math.max(1, Math.floor(Math.min(config.execution.taskTimeoutMinutes * 60_000, ports.remainingMs?.() ?? Infinity))),
    mcpServers: taskGrants(config, task),
  }, taskReportSchema, ports.signal);
  if (result.status !== 'ok') {
    return stop('blocked', `Provider call ${result.status}${result.errorCode ? ` (${result.errorCode})` : ''}`);
  }
  const report = taskReportSchema.parse(result.output);
  if (report.taskId !== task.id) return stop('blocked', `Task report is for ${report.taskId}, expected ${task.id}`);
  if (report.outcome !== 'done') return stop(report.stopReason ?? 'blocked', `Task reported ${report.outcome}: ${report.summary}`);

  const violations: string[] = [];
  if (await ports.git.head() !== before.head) violations.push('HEAD moved during the task (a commit was made)');
  if (await ports.git.branch() !== before.branch) violations.push('the checked-out branch changed during the task');
  const bound = await ports.bindings();
  if (bound.planHash !== state.planHash || bound.configHash !== state.configHash) {
    violations.push('the Flow plan or configuration changed during the task');
  }
  const changed = await ports.git.changes();
  for (const file of changed) {
    if (!owned(file, task.owns)) violations.push(`${file} is not owned by the task`);
    else if (protectedPath(file)) violations.push(`${file} is a protected path`);
    else if (!await ports.isConfined(file)) violations.push(`${file} is a symlink, a Git hook or escapes the repository`);
  }
  if (violations.length > 0) return stop('scope', `Scope violation: ${violations.join('; ')}`);
  if (changed.length === 0) return stop('blocked', 'Task produced no changes');

  await hooks.built();
  for (const checkId of task.checks) {
    const check = Object.hasOwn(config.checks, checkId) ? config.checks[checkId] : undefined;
    if (check === undefined) return stop('blocked', `Unknown check ${checkId}`);
    if (!('executable' in check)) continue;
    const record = await ports.runCheck(checkId, check, task.id, await ports.git.head());
    await hooks.evidence(record);
    if (record.outcome !== 'pass') return stop('blocked', `Check ${checkId} ${record.outcome}`);
  }

  // Checks execute project code, so inspect their changes before staging.
  const afterChecks: string[] = [];
  if (await ports.git.head() !== before.head) afterChecks.push('HEAD moved while checks ran');
  if (await ports.git.branch() !== before.branch) afterChecks.push('the checked-out branch changed while checks ran');
  const toCommit = await ports.git.changes();
  for (const file of toCommit) {
    if (!owned(file, task.owns)) afterChecks.push(`${file} was changed by a check and is not owned by the task`);
    else if (protectedPath(file)) afterChecks.push(`${file} is a protected path`);
    else if (!await ports.isConfined(file)) afterChecks.push(`${file} is a symlink, a Git hook or escapes the repository`);
  }
  if (afterChecks.length > 0) {
    return stop('scope', `Scope violation after checks: ${afterChecks.join('; ')}; ignore check outputs in Git or own them`);
  }

  try {
    return { commit: await ports.git.commit(toCommit, message(plan, task)) };
  } catch (error) {
    return stop('blocked', `Commit failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
