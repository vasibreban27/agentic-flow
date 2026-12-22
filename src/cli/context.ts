import {
  composeContext, composeDiffReviewContext, composePlanContext, composeReviewContext, diffReviewOutputRules,
  planOutputRules, reviewOutputRules, taskOutputRules,
} from '../core/context/compose.js';
import type { ComposedContext } from '../core/context/compose.js';
import type { Config, Plan, PlanTask, State, TaskFailure } from '../core/contracts/schemas.js';
import { describeGrants, offeredTools, plannerGrants, taskGrants } from '../core/policy/mcp.js';
import { shortcuts } from '../core/policy/shortcuts.js';
import type { PlanMode } from '../core/policy/shortcuts.js';
import { loadRole, loadShared, loadSkill } from '../infrastructure/assets/load.js';
import { readExcerpts, readInstructions } from '../infrastructure/context/excerpts.js';
import { discover } from '../infrastructure/discovery/scan.js';
import type { ReviewDiff } from '../infrastructure/git/review-diff.js';
import type { JsonStore } from '../infrastructure/filesystem/json-store.js';

// The build prompt for one task: shared policy, the task's role, the build skill, then
// discovery, project instructions, verified dependencies and readFirst excerpts as
// optional, redacted material within the configured token target. No model call.
export async function composeBuildContext(root: string, store: JsonStore, plan: Plan, config: Config,
  task: PlanTask, state: State, previous?: { failure: TaskFailure; kept: boolean }): Promise<ComposedContext> {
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
    external: describeGrants(config, taskGrants(config, task), task),
    ...(previous === undefined ? {} : { previous }),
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
  planId: string, baseCommit: string, mode: PlanMode = 'plan', mcp: readonly string[] = []): Promise<ComposedContext> {
  const shortcut = mode === 'plan' ? undefined : shortcuts[mode];
  const profile = await discover(root, store);
  // Shortcuts are proved by process checks, so manual ones are not offered; `flow plan` can use them.
  const offered = Object.entries(config.checks).filter(([, check]) => shortcut === undefined || check.evidence.type !== 'manual');
  const checks = offered.map(([id, check]) => ({
    id, evidence: check.evidence.type, ...(check.evidence.type === 'manual' ? { checklist: check.evidence.checklist } : {}),
  }));
  const servers = offeredTools(config, shortcut === undefined);
  return composePlanContext({
    external: describeGrants(config, plannerGrants(config, mcp)),
    shared: await loadShared(), role: await loadRole('planner'), skill: await loadSkill(mode), goal,
    constraints: {
      planId, baseCommit, schemaVersion: 2,
      kinds: shortcut === undefined ? kindRules : kindRules.filter(rule => rule.kind === 'implement'),
      checks, protectedBranches: config.branches.protected,
      pathRules: 'repository-relative with forward slashes and no trailing slash; readFirst lists files; no protected paths (.git, .flow, .claude, .github, a root hooks folder, .env*, keys, AGENTS.md, CLAUDE.md); no two tasks own the same path',
      limits: { maxTasks: shortcut?.maxTasks ?? 256 },
      ...(servers.length === 0 ? {} : { mcpServers: servers,
        mcpRules: 'task.mcp lists the external servers a developer needs while implementing, with a purpose; use [] unless the goal cannot be met without one. Use access write only when the goal asks for a change there, in one task only.' }),
    },
    outputRules: shortcut === undefined ? planOutputRules : `${planOutputRules} ${shortcut.rules}`, profile, instructions: await readInstructions(root, profile),
    targetTokens: config.execution.targetContextTokens,
  });
}

// The prompt for a diff that has no Flow plan.
export async function composeDiffReviewerContext(root: string, store: JsonStore, config: Config, id: string,
  diff: ReviewDiff): Promise<ComposedContext> {
  const profile = await discover(root, store);
  const { source, base, head, files, excluded, untracked } = diff;
  return composeDiffReviewContext({
    shared: await loadShared(), role: await loadRole('reviewer'), skill: await loadSkill('review'),
    request: { id, source, base, head, files, excluded, untracked }, diff: diff.text, diffTruncated: diff.truncated,
    outputRules: diffReviewOutputRules, profile, instructions: await readInstructions(root, profile),
    targetTokens: config.execution.targetContextTokens,
  });
}

// The review prompt for the whole plan diff (already capped by the caller).
export async function composeReviewerContext(root: string, store: JsonStore, plan: Plan, config: Config,
  state: State, diff: string, diffTruncated: boolean, corrected?: TaskFailure): Promise<ComposedContext> {
  const profile = await discover(root, store);
  return composeReviewContext({
    shared: await loadShared(), role: await loadRole('reviewer'), skill: await loadSkill('review'),
    plan, evidence: state.evidence, diff, diffTruncated, outputRules: reviewOutputRules,
    ...(corrected === undefined ? {} : { corrected }),
    profile, instructions: await readInstructions(root, profile), targetTokens: config.execution.targetContextTokens,
  });
}
