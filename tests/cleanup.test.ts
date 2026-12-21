import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import type { Config, Plan } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { saveState } from '../src/infrastructure/filesystem/journal.js';
import type { CleanupReport } from '../src/infrastructure/git/cleanup.js';
import { createWorkerWorktree } from '../src/infrastructure/git/worktrees.js';
import type { WorkerWorktree } from '../src/infrastructure/git/worktrees.js';
import { defaultConfig, fixtureRepo, git, samplePlan, scriptedAdapter, testNow } from './helpers.js';

const gone = (file: string) => access(file).then(() => false, () => true);
async function repo() {
  const root = await fixtureRepo();
  await runCli(['init'], root);
  await writeFile(path.join(root, '.gitignore'), 'cache/\nnode_modules/\n');
  await git(root, ['add', '.gitignore']);
  await git(root, ['commit', '-m', 'ignore']);
  const base = await git(root, ['rev-parse', 'HEAD']);
  const clean = (...args: string[]) => runCli(['clean', ...args], root) as Promise<CleanupReport>;
  const lease = (taskId = 'T1', links: string[] = []) => createWorkerWorktree(root, base, base, 'demo', taskId, links);
  return { root, base, clean, lease };
}
async function commitIn(worker: WorkerWorktree, file: string) {
  await writeFile(path.join(worker.worktreePath, file), `${file}\n`);
  await git(worker.worktreePath, ['add', file]);
  await git(worker.worktreePath, ['commit', '-m', file]);
  return git(worker.worktreePath, ['rev-parse', 'HEAD']);
}

describe('flow clean', { timeout: 120_000 }, () => {
  it('lists first, then removes a finished parallel run with its ignored files', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    const store = new JsonStore(root);
    const config: Config = { ...defaultConfig(), execution: { ...defaultConfig().execution, maxParallel: 2 },
      checks: { pass: { executable: process.execPath, args: ['-e', 'process.exit(0)'], cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' } } } };
    await store.write('config.json', config);
    const base = await git(root, ['rev-parse', 'HEAD']);
    const first = samplePlan().tasks[0]!;
    const plan: Plan = { ...samplePlan(), baseCommit: base, tasks: [
      { ...first, id: 'T1', owns: ['one.txt'], checks: ['pass'] }, { ...first, id: 'T2', owns: ['two.txt'], checks: ['pass'] }] };
    await store.write('plans/demo.json', plan);
    const draft = draftState(plan, config, testNow);
    await saveState(store, plan.id, draft);
    await saveState(store, plan.id, approve(draft, plan, config, base, testNow));
    const adapter = scriptedAdapter(async request => {
      await writeFile(path.join(request.cwd, request.taskId === 'T1' ? 'one.txt' : 'two.txt'), 'x\n');
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    });
    await runCli(['build', 'demo', '--provider', 'scripted', '--parallel', '2'], root, { adapter: () => adapter });

    const listed = await runCli(['clean'], root) as CleanupReport;
    expect(listed.worktrees.map(item => [item.taskId, item.status]).sort()).toEqual([
      ['T1', 'removable'], ['T2', 'removable'], ['integration', 'removable']]);
    for (const item of listed.worktrees) expect(await gone(item.path)).toBe(false);

    // The wave result is not in the plan state yet: resume still needs these worktrees.
    const state = await store.read('state/demo.json') as object;
    await store.write('state/demo.json', { ...state, expectedHead: base });
    expect((await runCli(['clean', '--confirm'], root) as CleanupReport).worktrees.map(item => item.status)).toEqual(['kept', 'kept', 'kept']);
    await store.write('state/demo.json', state);

    const removed = await runCli(['clean', '--confirm'], root) as CleanupReport;
    expect(removed.worktrees.map(item => item.status)).toEqual(['removed', 'removed', 'removed']);
    for (const item of removed.worktrees) expect(await gone(path.dirname(item.path))).toBe(true);
    expect((await git(root, ['worktree', 'list'])).split('\n')).toHaveLength(1);
    expect(await git(root, ['status', '--porcelain'])).toBe('');
    expect((await runCli(['clean'], root) as CleanupReport).worktrees).toEqual([]);
  });

  it('keeps uncommitted work, unmerged commits and a checked-out branch', async () => {
    const h = await repo();
    const [dirty, unmerged, named] = [await h.lease('T1'), await h.lease('T2'), await h.lease('T3')];
    await writeFile(path.join(dirty.worktreePath, 'draft.txt'), 'draft\n');
    await commitIn(unmerged, 'work.txt');
    await git(named.worktreePath, ['switch', '-q', '-c', 'rescue']);
    const report = await h.clean('--confirm');
    const reason = (id: string) => report.worktrees.find(item => item.taskId === id);
    expect(reason('T1')).toMatchObject({ status: 'kept', reason: expect.stringContaining('uncommitted') as string });
    expect(reason('T2')).toMatchObject({ status: 'kept', reason: expect.stringContaining('not on fixture') as string });
    expect(reason('T3')).toMatchObject({ status: 'kept', reason: expect.stringContaining('branch is checked out') as string });
    expect(await readFile(path.join(dirty.worktreePath, 'draft.txt'), 'utf8')).toContain('draft');
    // Once the same patch is on the branch, under another commit id, it is safe.
    await writeFile(path.join(h.root, 'other.txt'), 'other\n');
    await git(h.root, ['add', 'other.txt']);
    await git(h.root, ['commit', '-m', 'other']);
    await git(h.root, ['cherry-pick', await git(unmerged.worktreePath, ['rev-parse', 'HEAD'])]);
    expect((await h.clean('--confirm')).worktrees.find(item => item.taskId === 'T2')).toMatchObject({ status: 'removed' });
  });

  it('names ignored files and never follows a dependency link', async () => {
    const h = await repo();
    await mkdir(path.join(h.root, 'node_modules/dep'), { recursive: true });
    await writeFile(path.join(h.root, 'node_modules/dep/index.js'), 'original\n');
    const worker = await h.lease('T1', ['node_modules']);
    await mkdir(path.join(worker.worktreePath, 'cache'));
    await writeFile(path.join(worker.worktreePath, 'cache/result.csv'), '1\n');
    expect((await h.clean()).worktrees).toMatchObject([{ status: 'removable', ignored: ['cache/'] }]);
    expect((await h.clean('--confirm')).worktrees).toMatchObject([{ status: 'removed' }]);
    expect(await gone(worker.leaseDir)).toBe(true);
    expect(await readFile(path.join(h.root, 'node_modules/dep/index.js'), 'utf8')).toBe('original\n');
  });

  it('ignores other repositories and only reports what it cannot judge', async () => {
    const [mine, other, lost] = [await repo(), await repo(), await repo()];
    const foreign = await other.lease();
    const orphan = await lost.lease();
    const broken = await mine.lease();
    await writeFile(path.join(broken.leaseDir, 'lease.json'), '{}');
    await rm(lost.root, { recursive: true, maxRetries: 3 });
    const report = await mine.clean('--confirm');
    expect(report.worktrees).toEqual([]);
    expect(report.orphaned).toEqual(expect.arrayContaining([orphan.leaseDir, broken.leaseDir]));
    expect(report.orphaned).not.toContain(foreign.leaseDir);
    for (const item of [foreign, orphan, broken]) expect(await gone(item.worktreePath)).toBe(false);
  });

  it('rejects other arguments and an uninitialized repository', async () => {
    const root = await fixtureRepo();
    await expect(runCli(['clean'], root)).rejects.toThrow('flow init');
    await expect(runCli(['clean', '--force'], root)).rejects.toThrow('Usage: flow clean');
  });
});
