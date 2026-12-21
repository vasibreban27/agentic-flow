import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import type { Config, Plan } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { saveState, readJournal } from '../src/infrastructure/filesystem/journal.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { defaultConfig, fixtureRepo, git, samplePlan, scriptedAdapter, testNow } from './helpers.js';

async function setup(maxParallel = 2) {
  const root = await fixtureRepo();
  await runCli(['init'], root);
  const store = new JsonStore(root);
  const config: Config = { ...defaultConfig(), execution: { ...defaultConfig().execution, maxParallel },
    checks: { pass: { executable: process.execPath, args: ['-e', 'process.exit(0)'], cwd: '.', timeoutSeconds: 30,
      evidence: { type: 'exit-code' } } } };
  await store.write('config.json', config);
  const base = await git(root, ['rev-parse', 'HEAD']);
  const first = samplePlan().tasks[0]!;
  const plan: Plan = { ...samplePlan(), baseCommit: base, tasks: [
    { ...first, id: 'T1', owns: ['one.txt'], checks: ['pass'] },
    { ...first, id: 'T2', owns: ['two.txt'], checks: ['pass'] },
  ] };
  await store.write('plans/demo.json', plan);
  const draft = draftState(plan, config, testNow);
  await saveState(store, plan.id, draft);
  await saveState(store, plan.id, approve(draft, plan, config, base, testNow));
  return { root, base, store };
}

describe('M4 parallel CLI opt-in', { timeout: 120_000 }, () => {
  it('builds two independent tasks in isolated worktrees and records one wave event', async () => {
    const h = await setup();
    const roots: string[] = [];
    const adapter = scriptedAdapter(async request => {
      roots.push(request.cwd);
      await writeFile(path.join(request.cwd, request.taskId === 'T1' ? 'one.txt' : 'two.txt'), `${request.taskId}\n`);
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    });
    const result = await runCli(['build', 'demo', '--provider', 'scripted', '--parallel', '2'], h.root,
      { adapter: () => adapter }) as { status: string; tasks: { status: string }[] };
    expect(result.status).toBe('built');
    expect(result.tasks.map(task => task.status)).toEqual(['verified', 'verified']);
    expect(new Set(roots).size).toBe(2);
    expect(roots.every(root => root !== h.root)).toBe(true);
    expect((await readJournal(h.store, 'demo')).map(item => item.event)).toEqual([
      'draft', 'approve', 'start-run', 'integrate-wave', 'finish-build',
    ]);
    expect((await readFile(path.join(h.root, 'one.txt'), 'utf8')).replaceAll('\r\n', '\n')).toBe('T1\n');
    expect(await git(h.root, ['status', '--porcelain'])).toBe('');
    await expect(runCli(['verify', 'demo'], h.root)).resolves.toMatchObject({ status: 'complete' });
  });

  it('checks the Git identity before it starts a worker', async () => {
    const h = await setup();
    await git(h.root, ['config', 'user.name', ',']);
    const requests: AgentRequest[] = [];
    await expect(runCli(['build', 'demo', '--provider', 'scripted', '--parallel', '2'], h.root,
      { adapter: () => scriptedAdapter(() => ({}), requests) })).rejects.toThrow('no usable commit identity');
    expect(requests).toHaveLength(0);
    expect(await h.store.exists('waves/demo.json')).toBe(false);
  });

  it('refuses parallel mode unless maxParallel=2 was approved', async () => {
    const h = await setup(1);
    await expect(runCli(['build', 'demo', '--provider', 'scripted', '--parallel', '2'], h.root,
      { adapter: () => scriptedAdapter(async () => ({})) })).rejects.toThrow('maxParallel=2');
    expect(await git(h.root, ['rev-parse', 'HEAD'])).toBe(h.base);
    expect(await readJournal(h.store, 'demo')).toHaveLength(2);
  });
});
