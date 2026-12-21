import { mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import type { Config } from '../src/core/contracts/schemas.js';
import { validateConfig, validatePlan } from '../src/core/policy/validate.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { createWorkerWorktree, inspectWorkerWorktree, releaseWorkerWorktree } from '../src/infrastructure/git/worktrees.js';
import { defaultConfig, fixtureRepo, git, samplePlan, scriptedAdapter, tempRoot } from './helpers.js';

const linked = (links: string[], over: Partial<Config> = {}): Config => ({
  ...defaultConfig(), ...over, execution: { ...defaultConfig().execution, maxParallel: 2, worktreeLinks: links },
});
async function repoWithDependencies() {
  const root = await fixtureRepo();
  await writeFile(path.join(root, '.gitignore'), 'node_modules/\ncache/\n');
  await git(root, ['add', '.gitignore']);
  await git(root, ['commit', '-m', 'ignore']);
  await mkdir(path.join(root, 'node_modules/dep'), { recursive: true });
  await writeFile(path.join(root, 'node_modules/dep/index.js'), 'module.exports = 42;\n');
  return { root, base: await git(root, ['rev-parse', 'HEAD']) };
}

describe('worktree dependency links', { timeout: 120_000 }, () => {
  it('links an ignored directory, stays clean, and release keeps the original', async () => {
    const { root, base } = await repoWithDependencies();
    const lease = await createWorkerWorktree(root, base, base, 'run', 'T1', ['node_modules']);
    expect(await readFile(path.join(lease.worktreePath, 'node_modules/dep/index.js'), 'utf8')).toContain('42');
    expect(await inspectWorkerWorktree(lease)).toMatchObject({ clean: true, pristine: true });
    await mkdir(path.join(lease.worktreePath, 'cache'));
    await writeFile(path.join(lease.worktreePath, 'cache/x'), 'x');
    expect(await inspectWorkerWorktree(lease)).toMatchObject({ clean: true, pristine: false });
    await expect(releaseWorkerWorktree(lease, base)).rejects.toThrow('not clean');
    await rm(path.join(lease.worktreePath, 'cache'), { recursive: true });
    await releaseWorkerWorktree(lease, base);
    expect(await readdir(path.join(root, 'node_modules/dep'))).toEqual(['index.js']);
  });

  it('refuses missing and tracked directories before creating a worktree', async () => {
    const { root, base } = await repoWithDependencies();
    await expect(createWorkerWorktree(root, base, base, 'run', 'T1', ['cache'])).rejects.toThrow('install dependencies');
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src/a.txt'), 'a');
    await git(root, ['add', 'src']);
    await git(root, ['commit', '-m', 'src']);
    const head = await git(root, ['rev-parse', 'HEAD']);
    await expect(createWorkerWorktree(root, head, head, 'run', 'T1', ['src'])).rejects.toThrow('ignored by Git');
    expect((await git(root, ['worktree', 'list'])).split('\n')).toHaveLength(1);
  });

  it('detects a replaced link', async () => {
    const { root, base } = await repoWithDependencies();
    const lease = await createWorkerWorktree(root, base, base, 'run', 'T1', ['node_modules']);
    await unlink(path.join(lease.worktreePath, 'node_modules'));
    await mkdir(path.join(lease.worktreePath, 'node_modules'));
    await expect(inspectWorkerWorktree(lease)).rejects.toThrow('changed');
    await git(root, ['worktree', 'remove', '--force', lease.worktreePath]);
    await rm(lease.leaseDir, { recursive: true });
  });

  it('runs a parallel build whose checks import a dependency and leave ignored output', async () => {
    const { root, base } = await repoWithDependencies();
    await runCli(['init'], root);
    const script = "if (require('dep') !== 42) process.exit(1); require('node:fs').mkdirSync('cache', { recursive: true }); require('node:fs').writeFileSync('cache/out', 'x')";
    await writeFile(path.join(root, 'node_modules/check.js'), script);
    const pass = { executable: process.execPath, args: ['node_modules/check.js'], cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' as const } };
    await new JsonStore(root).write('config.json', linked(['node_modules'], { checks: { pass } }));
    const first = samplePlan().tasks[0]!;
    const adapter = scriptedAdapter(async request => {
      if (request.role === 'planner') return { output: { ...samplePlan(), baseCommit: base, tasks: [
        { ...first, id: 'T1', owns: ['one.txt'], checks: ['pass'] }, { ...first, id: 'T2', owns: ['two.txt'], checks: ['pass'] }] } };
      await writeFile(path.join(request.cwd, request.taskId === 'T1' ? 'one.txt' : 'two.txt'), 'x\n');
      return { output: { schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done',
        filesClaimed: [], evidence: [], concerns: [], stopReason: null, blockerCode: null } };
    });
    const deps = { adapter: () => adapter };
    await runCli(['plan', 'g', '--provider', 'claude', '--id', 'demo'], root, deps);
    await runCli(['approve', 'demo'], root);
    expect(await runCli(['build', 'demo', '--provider', 'codex', '--parallel', '2'], root, deps)).toMatchObject({ status: 'built', stop: null });
    expect(await runCli(['usage', 'demo'], root)).toMatchObject({ calls: 3, phases: { plan: 1, task: 2 } });
    expect(await git(root, ['status', '--porcelain'])).toBe('');
  });
});

it('validates link paths and keeps tasks out of linked directories', async () => {
  const root = await tempRoot();
  for (const links of [['../deps'], ['.git'], ['node_modules', 'node_modules/x']]) {
    await expect(validateConfig(linked(links), root), links.join()).rejects.toThrow();
  }
  const plan = samplePlan();
  const owns = { ...plan, tasks: [{ ...plan.tasks[0]!, owns: ['node_modules/dep'] }] };
  await expect(validatePlan(owns, linked(['node_modules']), root)).rejects.toThrow('linked dependency');
});
