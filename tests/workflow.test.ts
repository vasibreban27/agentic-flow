import { describe, expect, it } from 'vitest';
import { planSchema } from '../src/core/contracts/schemas.js';
import type { Config, Plan, State } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import {
  assertConsistent, block, complete, finishBuild, nextTask, reconcile, resumeRun, startRun, startTask,
  startVerify, taskBuilt, taskVerified, verifyPassed,
} from '../src/core/workflow/transitions.js';
import { defaultConfig, testNow, twoTaskPlan } from './helpers.js';

const config: Config = defaultConfig();
const plan: Plan = planSchema.parse(twoTaskPlan());
const c1 = '1'.repeat(40);
const c2 = '2'.repeat(40);
const draft = (): State => draftState(plan, config, testNow);
const approved = (): State => approve(draft(), plan, config, plan.baseCommit, testNow);
const running = (): State => startRun(approved(), plan, testNow);
const built = (): State => taskBuilt(startTask(running(), plan, config, 'T1', testNow), plan, 'T1', testNow);
const afterT1 = (): State => taskVerified(built(), plan, 'T1', c1, testNow);
const allVerified = (): State => {
  const s = startTask(afterT1(), plan, config, 'T2', testNow);
  return taskVerified(taskBuilt(s, plan, 'T2', testNow), plan, 'T2', c2, testNow);
};
const blockedBy = (reason: 'scope' | 'decision' | 'blocked' | 'limit'): State =>
  block(startTask(running(), plan, config, 'T1', testNow), plan, { reason, taskId: 'T1', detail: 'why' }, testNow);

// Each event with the plan statuses it is legal from; every other status must throw.
const events: Record<string, [State['status'][], (s: State) => State]> = {
  'start-run': [['approved'], s => startRun(s, plan, testNow)],
  'resume-run': [['blocked'], s => resumeRun(s, plan, { approvedRecovery: true }, testNow)],
  'finish-build': [['running'], s => finishBuild(s, plan, testNow)],
  'start-verify': [['built'], s => startVerify(s, plan, testNow)],
  'verify-passed': [['verifying'], s => verifyPassed(s, plan, testNow)],
  complete: [['verified'], s => complete(s, plan, testNow)],
  'start-task': [['running'], s => startTask(s, plan, config, 'T1', testNow)],
  'task-built': [['running'], s => taskBuilt(s, plan, 'T1', testNow)],
  'task-verified': [['running'], s => taskVerified(s, plan, 'T1', c1, testNow)],
  block: [['running', 'verifying'], s => block(s, plan, { reason: 'scope', taskId: null, detail: 'x' }, testNow)],
};
const base = (status: State['status']): State => {
  const everything = allVerified();
  const finished = (): State => finishBuild(everything, plan, testNow);
  const verifying = (): State => startVerify(finished(), plan, testNow);
  const verified = (): State => verifyPassed(verifying(), plan, testNow);
  switch (status) {
    case 'draft': return draft();
    case 'approved': return approved();
    case 'running': return running();
    case 'blocked': return blockedBy('blocked');
    case 'built': return finished();
    case 'verifying': return verifying();
    case 'verified': return verified();
    case 'complete': return complete(verified(), plan, testNow);
  }
};

describe('transition table', () => {
  const statuses = ['draft', 'approved', 'running', 'built', 'verifying', 'verified', 'blocked', 'complete'] as const;
  for (const [name, [allowed, run]] of Object.entries(events)) {
    for (const status of statuses) {
      if (allowed.includes(status)) continue;
      it(`${name} throws from ${status}`, () => {
        const state = base(status);
        const snapshot = structuredClone(state);
        expect(() => run(state)).toThrow(`${name} is not allowed while the plan is ${status}`);
        expect(state).toEqual(snapshot);
      });
    }
  }
  it('names the event, status and task in the error', () => {
    expect(() => startTask(approved(), plan, config, 'T1', testNow)).toThrow('start-task is not allowed while the plan is approved (task T1)');
  });
});

describe('happy path', () => {
  it('walks two dependent tasks, bumping seq and following commits', () => {
    const s0 = draft();
    const s1 = approved();
    const s2 = running();
    expect(nextTask(s2, plan)).toBe('T1');
    const s3 = startTask(s2, plan, config, 'T1', testNow);
    expect(s3.tasks[0]).toEqual({ id: 'T1', status: 'running', attempts: 1, commit: null });
    expect(nextTask(s3, plan)).toBeNull();
    const s4 = taskBuilt(s3, plan, 'T1', testNow);
    const s5 = taskVerified(s4, plan, 'T1', c1, testNow);
    expect(s5.expectedHead).toBe(c1);
    expect(nextTask(s5, plan)).toBe('T2');
    const s6 = allVerified();
    expect(s6.expectedHead).toBe(c2);
    expect(nextTask(s6, plan)).toBeNull();
    const s10 = complete(verifyPassed(startVerify(finishBuild(s6, plan, testNow), plan, testNow), plan, testNow), plan, testNow);
    expect([s0, s1, s2, s3, s4, s5].map(item => item.seq)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s10).toMatchObject({ status: 'complete', seq: 12, expectedHead: c2, stop: null });
    expect(s10.lastEvent).toMatchObject({ seq: 12, event: 'complete', from: 'verified', to: 'complete', head: c2 });
    expect(s5.lastEvent).toMatchObject({ event: 'task-verified', taskId: 'T1', head: c1 });
  });
  it('never mutates its input', () => {
    const state = running();
    const snapshot = structuredClone(state);
    const next = startTask(state, plan, config, 'T1', testNow);
    expect(state).toEqual(snapshot);
    expect(next).not.toBe(state);
    expect(next.tasks[1]).not.toBe(state.tasks[1]);
  });
});

describe('task rules', () => {
  it('allows only one running or built task', () => {
    expect(() => startTask(built(), plan, config, 'T2', testNow)).toThrow('another task');
    expect(() => startTask(startTask(running(), plan, config, 'T1', testNow), plan, config, 'T1', testNow)).toThrow('another task');
  });
  it('refuses a task whose dependencies are not verified', () => {
    expect(() => startTask(running(), plan, config, 'T2', testNow)).toThrow('dependencies not verified: T1');
  });
  it('refuses unknown tasks and wrong task states', () => {
    expect(() => startTask(running(), plan, config, 'T9', testNow)).toThrow('unknown task');
    expect(() => taskBuilt(running(), plan, 'T1', testNow)).toThrow('not running');
    expect(() => taskVerified(startTask(running(), plan, config, 'T1', testNow), plan, 'T1', c1, testNow)).toThrow('not built');
    expect(() => startTask(afterT1(), plan, config, 'T1', testNow)).toThrow('task is verified');
  });
  it('blocks with reason limit when attempts are exhausted', () => {
    let state = running();
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      state = startTask(state, plan, config, 'T1', testNow);
      state = block(state, plan, { reason: 'blocked', taskId: 'T1', detail: 'flaky' }, testNow);
      state = resumeRun(state, plan, { approvedRecovery: false }, testNow);
      if (attempt === 1) expect(nextTask(state, plan)).toBe('T1');
    }
    expect(nextTask(state, plan)).toBeNull();
    const limited = startTask(state, plan, config, 'T1', testNow);
    expect(limited.status).toBe('blocked');
    expect(limited.stop).toMatchObject({ reason: 'limit', taskId: 'T1' });
    expect(limited.lastEvent).toMatchObject({ event: 'block', stop: 'limit', taskId: 'T1' });
    expect(limited.tasks[0]).toMatchObject({ status: 'blocked', attempts: 2 });
    const strict: Config = { ...config, execution: { ...config.execution, maxAttemptsPerTask: 1 } };
    const once = block(startTask(running(), plan, strict, 'T1', testNow), plan, { reason: 'blocked', taskId: 'T1', detail: 'x' }, testNow);
    const again = resumeRun(once, plan, { approvedRecovery: false }, testNow);
    expect(startTask(again, plan, strict, 'T1', testNow).stop?.reason).toBe('limit');
    expect(nextTask(again, plan, 1)).toBeNull();
  });
});

describe('block and resume', () => {
  it('blocks a running or built task and the plan', () => {
    const fromRunning = blockedBy('scope');
    expect(fromRunning).toMatchObject({ status: 'blocked', stop: { reason: 'scope', taskId: 'T1', detail: 'why' } });
    expect(fromRunning.tasks[0]?.status).toBe('blocked');
    const fromBuilt = block(built(), plan, { reason: 'decision', taskId: 'T1', detail: 'd' }, testNow);
    expect(fromBuilt.tasks[0]?.status).toBe('blocked');
  });
  it('blocks a verifying plan without a task and refuses a task that is not active', () => {
    const verifying = base('verifying');
    const stopped = block(verifying, plan, { reason: 'blocked', taskId: null, detail: 'check failed' }, testNow);
    expect(stopped.stop).toMatchObject({ reason: 'blocked', taskId: null });
    expect(resumeRun(stopped, plan, { approvedRecovery: false }, testNow).status).toBe('running');
    expect(() => block(verifying, plan, { reason: 'blocked', taskId: 'T1', detail: 'x' }, testNow)).toThrow('task is verified');
    expect(() => block(running(), plan, { reason: 'blocked', taskId: 'T1', detail: 'x' }, testNow)).toThrow('task is pending');
    expect(() => block(running(), plan, { reason: 'blocked', taskId: 'T9', detail: 'x' }, testNow)).toThrow('unknown task');
  });
  it('refuses a block that would leave another task active', () => {
    expect(() => block(built(), plan, { reason: 'blocked', taskId: null, detail: 'x' }, testNow)).toThrow('Inconsistent');
  });
  it.each([['scope', true], ['decision', true], ['limit', true], ['blocked', false]] as const)(
    'resumeRun after a %s stop: approved recovery required = %s', (reason, needsApproval) => {
      const state = blockedBy(reason);
      if (needsApproval) {
        expect(() => resumeRun(state, plan, { approvedRecovery: false }, testNow)).toThrow('approved recovery');
      } else {
        expect(resumeRun(state, plan, { approvedRecovery: false }, testNow).status).toBe('running');
      }
      const resumed = resumeRun(state, plan, { approvedRecovery: true }, testNow);
      expect(resumed).toMatchObject({ status: 'running', stop: null });
      expect(resumed.lastEvent).toMatchObject({ event: 'resume-run', from: 'blocked', to: 'running', stop: null });
      expect(resumed.tasks[0]).toMatchObject({ status: 'blocked', attempts: 1 });
      expect(nextTask(resumed, plan)).toBe('T1');
    });
});

describe('assertConsistent', () => {
  const bad = (state: State, message: string) => expect(() => assertConsistent(state, plan)).toThrow(message);
  it('accepts every reachable state', () => {
    for (const status of ['draft', 'approved', 'running', 'blocked', 'built', 'verifying', 'verified', 'complete'] as const) {
      expect(() => assertConsistent(base(status), plan)).not.toThrow();
    }
  });
  it('rejects each invariant violation', () => {
    const run = running();
    bad({ ...run, tasks: [run.tasks[0]!] }, 'does not match the plan');
    bad({ ...run, tasks: [run.tasks[1]!, run.tasks[0]!] }, 'does not match the plan');
    const two = run.tasks.map(task => ({ ...task, status: 'running' as const, attempts: 1 }));
    bad({ ...run, tasks: two }, 'more than one');
    bad({ ...approved(), tasks: built().tasks }, 'while the plan is approved');
    bad({ ...run, stop: { reason: 'scope', taskId: null, detail: 'x' } }, 'exactly when');
    bad({ ...blockedBy('scope'), stop: null }, 'exactly when');
    bad({ ...draft(), tasks: [{ ...draft().tasks[0]!, attempts: 1 }, draft().tasks[1]!] }, 'started tasks');
    bad({ ...approved(), tasks: [{ ...draft().tasks[0]!, status: 'blocked' }, draft().tasks[1]!] }, 'started tasks');
    const finished = base('built');
    bad({ ...finished, tasks: [finished.tasks[0]!, { ...finished.tasks[1]!, status: 'pending', commit: null }] }, 'unverified');
    const done = base('complete');
    bad({ ...done, tasks: [{ ...done.tasks[0]!, commit: null }, done.tasks[1]!] }, 'commit');
    bad({ ...run, tasks: [{ ...run.tasks[0]!, commit: c1 }, run.tasks[1]!] }, 'commit');
  });
});

describe('reconcile', () => {
  const trailer = { planId: 'demo', taskId: 'T1' };
  const landed = { head: c1, parent: plan.baseCommit, trailer };
  it('returns the same object when HEAD is what Flow expects', () => {
    const state = built();
    expect(reconcile(state, plan, { head: state.expectedHead, parent: null, trailer: null }, testNow)).toBe(state);
  });
  it('verifies the task whose Flow commit landed before the state write', () => {
    const state = built();
    const next = reconcile(state, plan, landed, testNow);
    expect(next.tasks[0]).toMatchObject({ status: 'verified', commit: c1 });
    expect(next).toMatchObject({ expectedHead: c1, seq: state.seq + 1 });
    expect(next.lastEvent).toMatchObject({ event: 'reconcile', taskId: 'T1', head: c1 });
    expect(state.tasks[0]?.status).toBe('built');
  });
  it.each([
    ['wrong parent', { ...landed, parent: c2 }],
    ['null parent', { ...landed, parent: null }],
    ['missing trailer', { ...landed, trailer: null }],
    ['other plan', { ...landed, trailer: { planId: 'other', taskId: 'T1' } }],
    ['other task', { ...landed, trailer: { planId: 'demo', taskId: 'T2' } }],
  ])('refuses %s', (_name, observed) => {
    expect(() => reconcile(built(), plan, observed, testNow)).toThrow('HEAD moved outside Flow');
  });
  it('refuses when no task is built', () => {
    expect(() => reconcile(running(), plan, { ...landed, parent: running().expectedHead }, testNow)).toThrow(
      `expected ${plan.baseCommit}, found ${c1}`);
    expect(() => reconcile(startTask(running(), plan, config, 'T1', testNow), plan, landed, testNow)).toThrow('re-approve');
  });
});
