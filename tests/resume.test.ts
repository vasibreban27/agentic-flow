import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import { planSchema } from '../src/core/contracts/schemas.js';
import { draftState, approve } from '../src/core/state/approval.js';
import { finishBuild, startRun, startTask, taskBuilt, taskVerified } from '../src/core/workflow/transitions.js';
import { saveState, readJournal } from '../src/infrastructure/filesystem/journal.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { defaultConfig, fixtureRepo, git, samplePlan, scriptedAdapter, testNow } from './helpers.js';

async function setup() {
  const root = await fixtureRepo();
  await runCli(['init'], root);
  const store = new JsonStore(root);
  const config = defaultConfig();
  const baseCommit = await git(root, ['rev-parse', 'HEAD']);
  const first = samplePlan().tasks[0]!;
  const plan = planSchema.parse({ ...samplePlan(), baseCommit, tasks: [
    { ...first, id: 'T1', owns: ['one.txt'] },
    { ...first, id: 'T2', owns: ['two.txt'], dependsOn: ['T1'] },
  ] });
  await store.write('plans/demo.json', plan);
  await saveState(store, 'demo', draftState(plan, config, testNow));
  const approved = approve(draftState(plan, config, testNow), plan, config, baseCommit, testNow);
  await saveState(store, 'demo', approved);
  return { root, store, plan, config, approved, baseCommit };
}

describe('M3 status and resume', { timeout: 120_000 }, () => {
  it('resumes after a verified task without calling that worker again', async () => {
    const h = await setup();
    const requests: AgentRequest[] = [];
    const adapter = scriptedAdapter(async request => {
      if (request.taskId === 'T2' && requests.length === 2) throw new Error('simulated interruption');
      await writeFile(path.join(h.root, `${request.taskId === 'T1' ? 'one' : 'two'}.txt`), 'done\n');
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    }, requests);
    const deps = { adapter: () => adapter };
    await runCli(['build', 'demo', '--provider', 'scripted'], h.root, deps);
    const stopped = await runCli(['status', 'demo'], h.root) as { status: string; tasks: { status: string }[] };
    expect(stopped.status).toBe('blocked');
    expect(stopped.tasks.map(task => task.status)).toEqual(['verified', 'blocked']);
    const result = await runCli(['resume', 'demo', '--provider', 'scripted'], h.root, deps) as { status: string };
    expect(result.status).toBe('built');
    expect(requests.map(request => request.taskId)).toEqual(['T1', 'T2', 'T2']);
    expect((await readJournal(h.store, 'demo')).map(event => event.event)).toContain('resume-run');
    expect(await git(h.root, ['status', '--porcelain'])).toBe('');
  });

  it('reconciles a Flow commit saved after task-built and continues at the next task', async () => {
    const h = await setup();
    let state = startRun(h.approved, h.plan, testNow);
    await saveState(h.store, 'demo', state);
    state = startTask(state, h.plan, h.config, 'T1', testNow);
    await saveState(h.store, 'demo', state);
    state = taskBuilt(state, h.plan, 'T1', testNow);
    await saveState(h.store, 'demo', state);
    await writeFile(path.join(h.root, 'one.txt'), 'done\n');
    await git(h.root, ['add', 'one.txt']);
    await git(h.root, ['commit', '-m', 'flow(demo/T1): First', '-m', 'Flow-Plan: demo\nFlow-Task: T1']);
    const requests: AgentRequest[] = [];
    const adapter = scriptedAdapter(async request => {
      await writeFile(path.join(h.root, 'two.txt'), 'done\n');
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    }, requests);
    const result = await runCli(['resume', 'demo', '--provider', 'scripted'], h.root, { adapter: () => adapter }) as { status: string };
    expect(result.status).toBe('built');
    expect(requests.map(request => request.taskId)).toEqual(['T2']);
    expect((await readJournal(h.store, 'demo')).map(event => event.event)).toContain('reconcile');
  });

  it('refuses a Flow-like reconciliation commit that changed another path', async () => {
    const h = await setup();
    let state = startRun(h.approved, h.plan, testNow);
    await saveState(h.store, 'demo', state);
    state = startTask(state, h.plan, h.config, 'T1', testNow);
    await saveState(h.store, 'demo', state);
    state = taskBuilt(state, h.plan, 'T1', testNow);
    await saveState(h.store, 'demo', state);
    await writeFile(path.join(h.root, 'outside.txt'), 'unexpected\n');
    await git(h.root, ['add', 'outside.txt']);
    await git(h.root, ['commit', '-m', 'flow(demo/T1): forged', '-m', 'Flow-Plan: demo\nFlow-Task: T1']);
    await expect(runCli(['resume', 'demo', '--provider', 'fake'], h.root)).rejects.toThrow('out-of-scope path');
    expect((await h.store.read('state/demo.json') as { seq: number }).seq).toBe(state.seq);
  });

  it('refuses a moved HEAD and dirty worktree before dispatch', async () => {
    const h = await setup();
    const state = startRun(h.approved, h.plan, testNow);
    await saveState(h.store, 'demo', state);
    let calls = 0;
    const deps = { adapter: () => scriptedAdapter(() => { calls += 1; return {}; }) };
    await writeFile(path.join(h.root, 'stray.txt'), 'mine');
    await expect(runCli(['resume', 'demo', '--provider', 'scripted'], h.root, deps)).rejects.toThrow('clean working tree');
    await rm(path.join(h.root, 'stray.txt'));
    await git(h.root, ['commit', '--allow-empty', '-m', 'not Flow']);
    await expect(runCli(['resume', 'demo', '--provider', 'scripted'], h.root, deps)).rejects.toThrow('HEAD moved outside Flow');
    expect(calls).toBe(0);
    expect((await h.store.read('state/demo.json') as { seq: number }).seq).toBe(state.seq);
  });

  it('retries an interrupted unverified task and rejects an exhausted attempt', async () => {
    const h = await setup();
    let state = startRun(h.approved, h.plan, testNow);
    await saveState(h.store, 'demo', state);
    state = startTask(state, h.plan, h.config, 'T1', testNow);
    await saveState(h.store, 'demo', state);
    const requests: AgentRequest[] = [];
    const adapter = scriptedAdapter(async request => {
      await writeFile(path.join(h.root, `${request.taskId === 'T1' ? 'one' : 'two'}.txt`), 'done\n');
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    }, requests);
    expect(await runCli(['resume', 'demo', '--provider', 'scripted'], h.root, { adapter: () => adapter }))
      .toMatchObject({ status: 'built' });
    expect(requests.map(request => request.taskId)).toEqual(['T1', 'T2']);
    expect((await readJournal(h.store, 'demo')).map(event => event.event)).toContain('resume-run');

    const g = await setup();
    let exhausted = startRun(g.approved, g.plan, testNow);
    await saveState(g.store, 'demo', exhausted);
    exhausted = startTask(exhausted, g.plan, g.config, 'T1', testNow);
    await saveState(g.store, 'demo', exhausted);
    exhausted = { ...exhausted, tasks: exhausted.tasks.map(task => task.id === 'T1' ? { ...task, attempts: 2 } : task) };
    await saveState(g.store, 'demo', exhausted);
    let calls = 0;
    await expect(runCli(['resume', 'demo', '--provider', 'scripted'], g.root, {
      adapter: () => scriptedAdapter(() => { calls += 1; return {}; }),
    })).rejects.toThrow('attempt limit');
    expect(calls).toBe(0);
  });

  it('finishes built and verified checkpoints without a provider', async () => {
    const h = await setup();
    let state = startRun(h.approved, h.plan, testNow);
    await saveState(h.store, 'demo', state);
    for (const task of h.plan.tasks) {
      state = startTask(state, h.plan, h.config, task.id, testNow);
      await saveState(h.store, 'demo', state);
      state = taskBuilt(state, h.plan, task.id, testNow);
      await saveState(h.store, 'demo', state);
      await writeFile(path.join(h.root, task.owns[0]!), 'done\n');
      await git(h.root, ['add', task.owns[0]!]);
      await git(h.root, ['commit', '-m', `flow(demo/${task.id}): task`, '-m', `Flow-Plan: demo\nFlow-Task: ${task.id}`]);
      state = taskVerified(state, h.plan, task.id, await git(h.root, ['rev-parse', 'HEAD']), testNow);
      await saveState(h.store, 'demo', state);
    }
    state = finishBuild(state, h.plan, testNow);
    await saveState(h.store, 'demo', state);
    await runCli(['attest', 'demo', 'human-review', '--confirm'], h.root);
    const result = await runCli(['resume', 'demo'], h.root) as { status: string };
    expect(result.status).toBe('complete');
    expect((await readFile(path.join(h.root, '.flow', 'state', 'demo.json'), 'utf8'))).toContain('"status": "complete"');
  });
});
