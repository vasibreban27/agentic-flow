import {
  composeContext, composePlanContext, composeReviewContext, planOutputRules, reviewOutputRules, taskOutputRules,
} from '../core/context/compose.js';
import type { ComposedContext } from '../core/context/compose.js';
import type { Config, Plan, PlanTask, State } from '../core/contracts/schemas.js';
import { loadRole, loadShared, loadSkill } from '../infrastructure/assets/load.js';
import { readExcerpts, readInstructions } from '../infrastructure/context/excerpts.js';
import { discover } from '../infrastructure/discovery/scan.js';
import type { JsonStore } from '../infrastructure/filesystem/json-store.js';

// The build prompt for one task: shared policy, the task's role, the build skill, then
// discovery, project instructions, verified dependencies and readFirst excerpts as
// optional, redacted material within the configured token target. No model call.
export async function composeBuildContext(root: string, store: JsonStore, plan: Plan, config: Config,
  task: PlanTask, state: State): Promise<ComposedContext> {
  const profile = await discover(root, store);
  const progress = new Map(state.tasks.map(item => [item.id, item]));
  const titles = new Map(plan.tasks.map(item => [item.id, item.title]));
  return composeContext({
    shared: await loadShared(), role: await loadRole(task.role), skill: await loadSkill('build'),
    task, outputRules: taskOutputRules,
    checks: task.checks.flatMap(id => {
      const check = config.checks[id];
      return check === undefined ? [] : [{ id, check }];
    }),
    dependencies: task.dependsOn.map(id => ({ id, title: titles.get(id) ?? id, commit: progress.get(id)?.commit ?? null })),
    profile, instructions: await readInstructions(root, profile), excerpts: await readExcerpts(root, task.readFirst),
    targetTokens: config.execution.targetContextTokens,
  });
}

// Mirrors the validator: kinds with their roles and evidence rules (ADR 0004).
const kindRules = [
  { kind: 'implement', roles: ['developer', 'tester'], evidence: 'at least one check' },
  { kind: 'spike', roles: ['planner'], evidence: 'manual checks only; owns exactly one .md path' },
  { kind: 'experiment', roles: ['developer'], evidence: 'at least one metric check' },
  { kind: 'docs', roles: ['developer'], evidence: 'at least one check' },
  { kind: 'ops', roles: ['planner'], evidence: 'manual checks only; owns exactly one .md path; Flow never executes it' },
];

// The planning prompt: shared policy, planner role, plan skill and the goal, with the rules Flow
// enforces spelled out, then discovery and project instructions as optional redacted material.
export async function composePlanningContext(root: string, store: JsonStore, config: Config, goal: string,
  planId: string, baseCommit: string): Promise<ComposedContext> {
  const profile = await discover(root, store);
  const checks = Object.entries(config.checks).map(([id, check]) => ({
    id, evidence: check.evidence.type, ...(check.evidence.type === 'manual' ? { checklist: check.evidence.checklist } : {}),
  }));
  return composePlanContext({
    shared: await loadShared(), role: await loadRole('planner'), skill: await loadSkill('plan'), goal,
    constraints: {
      planId, baseCommit, schemaVersion: 2, kinds: kindRules, checks, protectedBranches: config.branches.protected,
      pathRules: 'repository-relative with forward slashes and no trailing slash; readFirst lists files; no protected paths (.git, .flow, .claude, .github, a root hooks folder, .env*, keys, AGENTS.md, CLAUDE.md); no two tasks own the same path',
      limits: { maxTasks: 256 },
    },
    outputRules: planOutputRules, profile, instructions: await readInstructions(root, profile),
    targetTokens: config.execution.targetContextTokens,
  });
}

// The review prompt for the whole plan diff (already capped by the caller).
export async function composeReviewerContext(root: string, store: JsonStore, plan: Plan, config: Config,
  state: State, diff: string, diffTruncated: boolean): Promise<ComposedContext> {
  const profile = await discover(root, store);
  return composeReviewContext({
    shared: await loadShared(), role: await loadRole('reviewer'), skill: await loadSkill('review'),
    plan, evidence: state.evidence, diff, diffTruncated, outputRules: reviewOutputRules,
    profile, instructions: await readInstructions(root, profile), targetTokens: config.execution.targetContextTokens,
  });
}
