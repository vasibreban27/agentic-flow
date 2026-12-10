import { describe, expect, it } from 'vitest';
import { defaultConfig, planSchema } from '../src/core/contracts/schemas.js';
import type { Config, State } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { attest, compareMetric, findAttestation, resolvePointer } from '../src/core/state/evidence.js';
import { samplePlan } from './helpers.js';

const head = 'a'.repeat(40);
const other = 'b'.repeat(40);
const now = '2026-01-01T00:00:00.000Z';

function approvedState(config: Config = defaultConfig()): State {
  const plan = planSchema.parse(samplePlan());
  return approve(draftState(plan, config, now), plan, config, head, now);
}

describe('resolvePointer', () => {
  const doc = { a: { 'b/c': 1, 'd~e': 2 }, list: [10, 20], '': 'empty' };
  it('resolves the document, members and escapes', () => {
    expect(resolvePointer(doc, '')).toBe(doc);
    expect(resolvePointer(doc, '/a/b~1c')).toBe(1);
    expect(resolvePointer(doc, '/a/d~0e')).toBe(2);
    expect(resolvePointer(doc, '/')).toBe('empty');
    expect(resolvePointer(doc, '/a/missing')).toBeUndefined();
  });
  it('decodes ~1 before ~0', () => {
    expect(resolvePointer({ '~1': 'x', '/': 'y' }, '/~01')).toBe('x');
  });
  it('indexes arrays strictly', () => {
    expect(resolvePointer(doc, '/list/0')).toBe(10);
    expect(resolvePointer(doc, '/list/1')).toBe(20);
    expect(resolvePointer(doc, '/list/01')).toBeUndefined();
    expect(resolvePointer(doc, '/list/2')).toBeUndefined();
    expect(resolvePointer(doc, '/list/-')).toBeUndefined();
    expect(resolvePointer(doc, '/list/-1')).toBeUndefined();
    expect(resolvePointer(doc, '/list/length')).toBeUndefined();
  });
  it('never reads the prototype', () => {
    expect(resolvePointer({}, '/__proto__')).toBeUndefined();
    expect(resolvePointer({}, '/constructor')).toBeUndefined();
    expect(resolvePointer({ a: 1 }, '/a/toString')).toBeUndefined();
    expect(resolvePointer(null, '/a')).toBeUndefined();
  });
});

describe('compareMetric', () => {
  it('evaluates each comparison', () => {
    expect(compareMetric(2, '>=', 2)).toBe(true);
    expect(compareMetric(1, '>=', 2)).toBe(false);
    expect(compareMetric(2, '<=', 2)).toBe(true);
    expect(compareMetric(3, '<=', 2)).toBe(false);
    expect(compareMetric(2, '==', 2)).toBe(true);
    expect(compareMetric(2, '==', 3)).toBe(false);
  });
});

describe('attestations', () => {
  const config = defaultConfig();
  const plan = planSchema.parse(samplePlan());
  it('attest binds to plan hash and HEAD without mutating the input', () => {
    const state = approvedState();
    const snapshot = structuredClone(state);
    const next = attest(state, plan, config, 'human-review', null, head, now);
    expect(state).toEqual(snapshot);
    expect(next.attestations).toEqual([{
      checkId: 'human-review', taskId: null, items: ['A person reviewed the result against the acceptance criteria'],
      planHash: state.planHash, commit: head, attestedAt: now,
    }]);
    expect(next.status).toBe('approved');
    expect(next.seq).toBe(state.seq);
    expect(next.lastEvent).toEqual(state.lastEvent);
  });
  it('findAttestation ignores other commits, plan hashes and task bindings', () => {
    const state = attest(approvedState(), plan, config, 'human-review', null, head, now);
    expect(findAttestation(state, 'human-review', null, head)).toBeDefined();
    expect(findAttestation(state, 'human-review', null, other)).toBeUndefined();
    expect(findAttestation(state, 'human-review', 'T1', head)).toBeUndefined();
    expect(findAttestation(state, 'other', null, head)).toBeUndefined();
    expect(findAttestation({ ...state, planHash: 'c'.repeat(64) }, 'human-review', null, head)).toBeUndefined();
    const forTask = attest(approvedState(), plan, config, 'human-review', 'T1', head, now);
    expect(findAttestation(forTask, 'human-review', 'T1', head)).toBeDefined();
    expect(findAttestation(forTask, 'human-review', null, head)).toBeUndefined();
  });
  it('rejects drafts, unknown and non-manual checks, unusable bindings and duplicates', () => {
    const draft = draftState(plan, config, now);
    expect(() => attest(draft, plan, config, 'human-review', null, head, now)).toThrow('approve the plan first');
    const state = approvedState();
    expect(() => attest(state, plan, config, 'nope', null, head, now)).toThrow('Unknown check');
    const withExit: Config = { ...config, checks: { ...config.checks, unit: {
      executable: 'node', args: [], cwd: '.', timeoutSeconds: 1, evidence: { type: 'exit-code' },
    } } };
    expect(() => attest(state, plan, withExit, 'unit', null, head, now)).toThrow('manual');
    expect(() => attest(state, plan, config, 'human-review', 'T9', head, now)).toThrow('Unknown task');
    const noList = { ...plan, tasks: [{ ...plan.tasks[0]!, checks: [] }] };
    expect(() => attest(state, noList, config, 'human-review', null, head, now)).toThrow('No task');
    const twoTasks = { ...plan, tasks: [plan.tasks[0]!, { ...plan.tasks[0]!, id: 'T2', checks: [] }] };
    expect(() => attest(state, twoTasks, config, 'human-review', 'T2', head, now)).toThrow('does not list');
    const once = attest(state, plan, config, 'human-review', null, head, now);
    expect(() => attest(once, plan, config, 'human-review', null, head, now)).toThrow('already');
    expect(() => attest(once, plan, config, 'human-review', 'T1', head, now)).not.toThrow();
  });
});
