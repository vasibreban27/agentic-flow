import type { Config, Plan, PlanTask, State } from '../contracts/schemas.js';
import { assertCheckout, cap } from './build.js';
import type { BuildPorts } from './build.js';
import { executeTask, owned } from './execute-task.js';
import { isBlocking } from './review.js';
import type { ReviewReport } from './review.js';
import { fixBuilt, fixStopped, startFix } from './transitions.js';

export const fixTaskId = 'review-fix';
const maxFindings = 64;
const limit = 8192;

// One task over the approved scope of the whole plan: its owned paths and process checks, nothing wider.
export function fixTask(plan: Plan, config: Config, report: ReviewReport): PlanTask {
  const findings = report.findings.filter(isBlocking);
  if (findings.length === 0) throw new Error('The stored review has no blocking finding to fix');
  if (findings.length > maxFindings) throw new Error(`The review has ${findings.length} blocking findings; create a new plan instead`);
  const owns = [...new Set(plan.tasks.flatMap(task => task.owns))];
  return {
    id: fixTaskId, title: 'Fix blocking review findings', kind: 'implement', role: 'developer', dependsOn: [], owns,
    readFirst: [...new Set(findings.map(item => item.file).filter(file => owned(file, owns)))],
    acceptanceCriteria: findings.map(item =>
      `Resolve this ${item.severity} review finding in ${item.file}: ${item.reason} (evidence: ${item.evidence})`.slice(0, limit)),
    checks: [...new Set(plan.tasks.flatMap(task => task.checks))].filter(id => {
      const check = config.checks[id];
      return check !== undefined && 'executable' in check;
    }),
    risk: plan.tasks.some(task => task.risk === 'sensitive') ? 'sensitive' : 'normal', tier: config.routing.developer,
  };
}

// One bounded developer call for the blocking findings of a review. A person starts it, so it is the
// approved recovery of a `decision` stop. Success returns to `built`; verify then needs a new review.
export async function runFix(state: State, plan: Plan, config: Config, report: ReviewReport, ports: BuildPorts): Promise<State> {
  if (state.status !== 'blocked' || state.stop?.reason !== 'decision' || state.stop.taskId !== null
    || state.tasks.some(task => task.status !== 'verified')) {
    throw new Error(`Fix starts only after a review found blocking findings (plan is ${state.status})`);
  }
  const used = state.reviewFixes ?? 0;
  if (used >= config.execution.maxReviewFixRounds) {
    throw new Error(`No review fix round is left (${used} of ${config.execution.maxReviewFixRounds} used); create a new plan`);
  }
  const task = fixTask(plan, config, report);
  await assertCheckout(config, ports);
  if (await ports.git.head() !== state.expectedHead) throw new Error('HEAD does not match the checkpoint');
  const spent = await ports.spentCalls?.() ?? 0;
  if (spent + 2 > config.execution.maxAgentCalls) {
    throw new Error(`A fix needs two calls, the fix and a new review; ${spent} of ${config.execution.maxAgentCalls} are used`);
  }

  const clock = ports.monotonicMs ?? (() => performance.now());
  const deadline = clock() + config.execution.maxRunMinutes * 60_000;
  const before = { head: state.expectedHead, branch: await ports.git.branch() };
  let current = startFix(state, plan, ports.now());
  await ports.save(current);
  const outcome = await executeTask(current, plan, config, task, { ...ports, remainingMs: () => deadline - clock() }, before, {
    built: async () => {},
    evidence: async record => {
      current = { ...current, evidence: [...current.evidence, record] };
      await ports.save(current);
    },
  });
  if (outcome.stop === undefined) {
    current = fixBuilt(current, plan, outcome.commit, ports.now());
  } else {
    // A call that left nothing behind, such as a rate limit, does not use up the round.
    const untouched = outcome.stop.reason !== 'scope' && await ports.git.head() === before.head
      && (await ports.git.changes()).length === 0;
    current = fixStopped(current, plan, untouched
      ? { reason: 'decision', detail: cap(`Review fix changed nothing: ${outcome.stop.detail}; the review findings are still open`), counted: false }
      : { reason: outcome.stop.reason === 'scope' ? 'scope' : 'limit', counted: true,
        detail: cap(`Review fix failed: ${outcome.stop.detail}; inspect the changes, then create a new plan`) }, ports.now());
  }
  await ports.save(current);
  return current;
}
