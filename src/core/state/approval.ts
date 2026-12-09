import { createHash } from 'node:crypto';
import { approvalSchema, configSchema, planSchema, stateSchema } from '../contracts/schemas.js';
import type { Config, Plan, State } from '../contracts/schemas.js';

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}
export function hash(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
export function draftState(plan: Plan, config: Config): State {
  return stateSchema.parse({
    schemaVersion: 2, planId: plan.id, planHash: hash(planSchema.parse(plan)),
    configHash: hash(configSchema.parse(config)), baseCommit: plan.baseCommit,
    status: 'draft', approval: null, evidence: [], attestations: [],
  });
}
export function assertBinding(state: State, plan: Plan, config: Config, head: string): void {
  const expected = draftState(plan, config);
  for (const field of ['planId', 'planHash', 'configHash', 'baseCommit'] as const) {
    if (state[field] !== expected[field]) throw new Error(`Approval binding changed: ${field}; create a new draft`);
  }
  if (head !== plan.baseCommit) throw new Error('HEAD changed; create a new draft');
  if (state.status !== 'draft') {
    const approval = approvalSchema.parse(state.approval);
    for (const field of ['planHash', 'configHash', 'baseCommit'] as const) {
      if (approval[field] !== state[field]) throw new Error(`Invalid approval: ${field}`);
    }
  } else if (state.approval !== null) throw new Error('Draft cannot contain approval');
}
export function approve(state: State, plan: Plan, config: Config, head: string, now: string): State {
  assertBinding(state, plan, config, head);
  if (state.status !== 'draft') throw new Error('Only a draft can transition to approved');
  return stateSchema.parse({ ...state, status: 'approved', approval: {
    schemaVersion: 1, planHash: state.planHash, configHash: state.configHash,
    baseCommit: state.baseCommit, approvedAt: now,
  } });
}
