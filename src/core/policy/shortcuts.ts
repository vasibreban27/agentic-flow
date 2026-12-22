import type { Config, Plan } from '../contracts/schemas.js';

export type PlanMode = 'plan' | 'debug' | 'refactor';

// A shortcut only narrows what a plan may contain. Approval, build and verify are the same.
export const shortcuts = {
  debug: {
    maxTasks: 1,
    rules: [
      'Plan one bugfix with exactly one implement task that has at least one process check.',
      'The task owns the smallest fix and a regression test that fails before the fix and passes after it.',
      'You are read-only and cannot run code. Trace the cause in the source, record it as a decision, and say it is unconfirmed.',
    ].join(' '),
  },
  refactor: {
    maxTasks: 4,
    rules: [
      'Plan a refactor of at most 4 implement tasks, each with at least one process check.',
      'Every task keeps observable behavior and public interfaces unchanged, and its acceptance criteria say so.',
      'If the affected behavior has no tests, the first task adds characterization tests and changes no source file.',
    ].join(' '),
  },
} as const;

const isProcessCheck = (config: Config, id: string): boolean =>
  Object.hasOwn(config.checks, id) && 'executable' in config.checks[id]!;

// Called before the provider, so a missing prerequisite costs no call.
export function assertShortcutReady(mode: Exclude<PlanMode, 'plan'>, config: Config): void {
  if (!Object.keys(config.checks).some(id => isProcessCheck(config, id))) {
    throw new Error(`flow ${mode} needs at least one process check in .flow/config.json to prove the result`);
  }
}

export function assertShortcutPlan(mode: Exclude<PlanMode, 'plan'>, plan: Plan, config: Config): void {
  const { maxTasks } = shortcuts[mode];
  if (plan.tasks.length > maxTasks) {
    throw new Error(`A ${mode} plan has at most ${maxTasks} task(s), found ${plan.tasks.length}; use flow plan for larger work`);
  }
  for (const task of plan.tasks) {
    if ((task.mcp ?? []).some(use => use.access === 'write')) throw new Error(`Task ${task.id}: a ${mode} plan cannot write to external servers; use flow plan`);
    if (task.kind !== 'implement') throw new Error(`Task ${task.id}: a ${mode} plan has only implement tasks`);
    if (!task.checks.some(id => isProcessCheck(config, id))) throw new Error(`Task ${task.id}: a ${mode} plan needs a process check on every task`);
  }
}
