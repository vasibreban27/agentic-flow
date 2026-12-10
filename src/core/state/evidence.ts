import { stateSchema } from '../contracts/schemas.js';
import type { Config, Plan, State } from '../contracts/schemas.js';

type Attestation = State['attestations'][number];

// RFC 6901. Returns undefined for anything that does not resolve.
export function resolvePointer(document: unknown, pointer: string): unknown {
  if (pointer === '') return document;
  if (!pointer.startsWith('/')) return undefined;
  let current: unknown = document;
  for (const raw of pointer.slice(1).split('/')) {
    const segment = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(segment)) return undefined;
      const index = Number(segment);
      if (!Number.isSafeInteger(index) || index >= current.length) return undefined;
      current = current[index] as unknown;
    } else if (typeof current === 'object' && current !== null) {
      if (!Object.hasOwn(current, segment)) return undefined;
      current = (current as Record<string, unknown>)[segment];
    } else return undefined;
  }
  return current;
}

export function compareMetric(value: number, comparison: '>=' | '<=' | '==', threshold: number): boolean {
  if (comparison === '>=') return value >= threshold;
  if (comparison === '<=') return value <= threshold;
  return value === threshold;
}

export function findAttestation(
  state: State, checkId: string, taskId: string | null, head: string,
): Attestation | undefined {
  return state.attestations.find(item => item.checkId === checkId && item.taskId === taskId
    && item.commit === head && item.planHash === state.planHash);
}

export function attest(
  state: State, plan: Plan, config: Config, checkId: string, taskId: string | null, head: string, now: string,
): State {
  if (state.status === 'draft') throw new Error('Cannot attest a draft; approve the plan first');
  const check = Object.hasOwn(config.checks, checkId) ? config.checks[checkId] : undefined;
  if (!check) throw new Error(`Unknown check: ${checkId}`);
  if (check.evidence.type !== 'manual') throw new Error(`Check ${checkId} is not a manual check; only manual checks are attested`);
  if (taskId !== null) {
    const task = plan.tasks.find(item => item.id === taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    if (!task.checks.includes(checkId)) throw new Error(`Task ${taskId} does not list check ${checkId}`);
  } else if (!plan.tasks.some(item => item.checks.includes(checkId))) {
    throw new Error(`No task lists check ${checkId}; the attestation could never be used`);
  }
  if (findAttestation(state, checkId, taskId, head)) throw new Error('Attestation already recorded for this check, task and commit');
  return stateSchema.parse({
    ...state,
    attestations: [...state.attestations, {
      checkId, taskId, items: [...check.evidence.checklist], planHash: state.planHash, commit: head, attestedAt: now,
    }],
  });
}
