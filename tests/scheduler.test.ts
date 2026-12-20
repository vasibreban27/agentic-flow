import { describe, expect, it } from 'vitest';
import type { Plan, State } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { selectWave } from '../src/core/workflow/scheduler.js';
import { startRun, startTask, taskBuilt, taskVerified } from '../src/core/workflow/transitions.js';
import { defaultConfig, samplePlan, testNow } from './helpers.js';

const config = defaultConfig();
const first = samplePlan().tasks[0]!;
const planWith = (...tasks: Plan['tasks']): Plan => ({ ...samplePlan(), tasks });
const task = (id: string, owns: string[], dependsOn: string[] = [], risk: 'normal' | 'sensitive' = 'normal') =>
  ({ ...first, id, owns, dependsOn, risk });
const running = (plan: Plan): State => startRun(approve(draftState(plan, config, testNow), plan, config, plan.baseCommit, testNow), plan, testNow);

describe('M4 wave selection', () => {
  it('picks two disjoint eligible tasks in plan order', () => {
    const plan = planWith(task('T1', ['src/a.ts']), task('T2', ['docs/b.md']), task('T3', ['src/c.ts']));
    const state = running(plan);
    expect(selectWave(state, plan, 2, 2)).toEqual(['T1', 'T2']);
    expect(state.tasks.every(item => item.status === 'pending')).toBe(true);
  });

  it('waits for dependencies verified at the wave base', () => {
    const plan = planWith(task('T1', ['src/a.ts']), task('T2', ['src/b.ts'], ['T1']), task('T3', ['src/c.ts']));
    const state = running(plan);
    expect(selectWave(state, plan, 2, 2)).toEqual(['T1', 'T3']);
    const built = taskBuilt(startTask(state, plan, config, 'T1', testNow), plan, 'T1', testNow);
    const verified = taskVerified(built, plan, 'T1', '1'.repeat(40), testNow);
    expect(selectWave(verified, plan, 2, 2)).toEqual(['T2', 'T3']);
  });

  it.each([
    [['src'], ['src/a.ts']],
    [['src/a.ts'], ['src']],
    [['src/a.ts'], ['SRC/A.ts']],
    [['src/cafe\u0301.ts'], ['src/caf\u00e9.ts']],
  ])('keeps overlapping or platform-ambiguous scopes in separate waves', (left, right) => {
    const plan = planWith(task('T1', left), task('T2', right), task('T3', ['docs/independent.md']));
    expect(selectWave(running(plan), plan, 2, 2)).toEqual(['T1', 'T3']);
  });

  it('does not confuse path prefixes with ancestor scopes', () => {
    const plan = planWith(task('T1', ['src/a']), task('T2', ['src/ab']));
    expect(selectWave(running(plan), plan, 2, 2)).toEqual(['T1', 'T2']);
  });

  it('honors one-worker configuration and keeps sensitive work alone', () => {
    const plan = planWith(task('T1', ['src/a.ts'], [], 'sensitive'), task('T2', ['src/b.ts']));
    expect(selectWave(running(plan), plan, 2, 2)).toEqual(['T1']);
    const ordinary = planWith(task('T1', ['src/a.ts']), task('T2', ['src/b.ts'], [], 'sensitive'));
    expect(selectWave(running(ordinary), ordinary, 2, 2)).toEqual(['T1']);
    expect(selectWave(running(ordinary), ordinary, 1, 2)).toEqual(['T1']);
  });

  it('skips exhausted attempts and refuses an active task', () => {
    const plan = planWith(task('T1', ['src/a.ts']), task('T2', ['src/b.ts']));
    const state = running(plan);
    const exhausted: State = { ...state, tasks: [{ ...state.tasks[0]!, status: 'blocked', attempts: 2 }, state.tasks[1]!] };
    expect(selectWave(exhausted, plan, 2, 2)).toEqual(['T2']);
    const active = startTask(state, plan, config, 'T1', testNow);
    expect(() => selectWave(active, plan, 2, 2)).toThrow('active task');
  });

  it('rejects invalid limits and a state outside a build', () => {
    const plan = planWith(task('T1', ['src/a.ts']));
    expect(() => selectWave(running(plan), plan, 0, 2)).toThrow('maxParallel');
    expect(() => selectWave(running(plan), plan, 3, 2)).toThrow('maxParallel');
    expect(() => selectWave(running(plan), plan, 2, 0)).toThrow('maxAttempts');
    expect(() => selectWave(draftState(plan, config, testNow), plan, 2, 2)).toThrow('running');
  });
});
