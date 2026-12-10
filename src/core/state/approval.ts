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
function identity(plan: Plan, config: Config) {
  return {
    schemaVersion: 2 as const, planId: plan.id, planHash: hash(planSchema.parse(plan)),
    configHash: hash(configSchema.parse(config)), baseCommit: plan.baseCommit,
  };
}
export function draftState(plan: Plan, config: Config, now: string): State {
  return stateSchema.parse({
    ...identity(plan, config), status: 'draft', approval: null, seq: 0, expectedHead: plan.baseCommit, stop: null,
    tasks: plan.tasks.map(task => ({ id: task.id, status: 'pending', attempts: 0, commit: null })),
    lastEvent: {
      seq: 0, at: now, event: 'draft', from: null, to: 'draft', taskId: null, stop: null, head: plan.baseCommit,
    },
    evidence: [], attestations: [],
  });
}
export function assertBinding(state: State, plan: Plan, config: Config, head: string): void {
  const expected = identity(plan, config);
  for (const field of ['planId', 'planHash', 'configHash', 'baseCommit'] as const) {
    if (state[field] !== expected[field]) throw new Error(`Approval binding changed: ${field}; create a new draft`);
  }
  if (state.status === 'draft' || state.status === 'approved') {
    if (head !== plan.baseCommit) throw new Error('HEAD changed; create a new draft');
  } else if (head !== state.expectedHead) {
    throw new Error('HEAD does not match the commit Flow expects; run reconciliation');
  }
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
  return stateSchema.parse({
    ...state, status: 'approved', seq: state.seq + 1,
    approval: {
      schemaVersion: 1, planHash: state.planHash, configHash: state.configHash,
      baseCommit: state.baseCommit, approvedAt: now,
    },
    lastEvent: {
      seq: state.seq + 1, at: now, event: 'approve', from: 'draft', to: 'approved', taskId: null, stop: null,
      head: state.expectedHead,
    },
  });
}
