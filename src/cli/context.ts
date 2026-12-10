import { composeContext, taskOutputRules } from '../core/context/compose.js';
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
    dependencies: task.dependsOn.map(id => ({ id, title: titles.get(id) ?? id, commit: progress.get(id)?.commit ?? null })),
    profile, instructions: await readInstructions(root, profile), excerpts: await readExcerpts(root, task.readFirst),
    targetTokens: config.execution.targetContextTokens,
  });
}
