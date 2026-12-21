import { lstat, mkdir, mkdtemp, readFile, realpath, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commitSchema, idSchema } from '../../core/contracts/schemas.js';
import { isWithin } from '../../core/policy/paths.js';
import { runProcess } from '../process/runner.js';
import { branch, changes, head } from './repository.js';

export interface WorkerWorktree {
  leaseDir: string;
  worktreePath: string;
  primaryRoot: string;
  featureBranch: string;
  featureHead: string;
  baseCommit: string;
  runId: string;
  taskId: string;
}

async function git(root: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ executable: 'git', args, cwd: root, timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
  if (result.reason !== 'exit' || result.exitCode !== 0) {
    throw new Error(`git ${args[0] ?? ''} failed (${result.reason}${result.exitCode === null ? '' : ` ${result.exitCode}`})`);
  }
  return result.stdout.trim();
}

function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

async function leaseRoot(): Promise<string> {
  const root = path.join(os.homedir(), '.agentic-flow', 'worktrees');
  await mkdir(root, { recursive: true, mode: 0o700 });
  return realpath(root);
}

async function primary(root: string, expectedHead: string): Promise<{ root: string; branch: string }> {
  const resolved = await realpath(root);
  const dotGit = await lstat(path.join(resolved, '.git'));
  if (!dotGit.isDirectory()) throw new Error('Expected the primary checkout, not a linked worktree');
  const top = await realpath(await git(resolved, ['rev-parse', '--show-toplevel']));
  if (!samePath(top, resolved)) throw new Error('Expected the primary checkout root');
  const name = await branch(resolved);
  if (name === null) throw new Error('Primary checkout needs a feature branch');
  if (await head(resolved) !== expectedHead) throw new Error('Primary HEAD moved');
  if ((await changes(resolved)).length > 0) throw new Error('Primary checkout must be clean');
  return { root: resolved, branch: name };
}

// The lease is written before Git creates the worktree. On a crash, its
// directory remains outside the project and names the intended checkout.
export async function createWorkerWorktree(
  primaryRoot: string, expectedFeatureHead: string, baseCommit: string, runId: string, taskId: string,
): Promise<WorkerWorktree> {
  const featureHead = commitSchema.parse(expectedFeatureHead);
  const base = commitSchema.parse(baseCommit);
  idSchema.parse(runId);
  idSchema.parse(taskId);
  const checkout = await primary(primaryRoot, featureHead);
  await git(checkout.root, ['cat-file', '-e', `${base}^{commit}`]);

  const leaseDir = await mkdtemp(path.join(await leaseRoot(), 'agentic-flow-worktree-'));
  const worktreePath = path.join(leaseDir, 'workspace');
  if (isWithin(checkout.root, leaseDir)) throw new Error(`Worktree lease is inside the primary checkout: ${leaseDir}`);
  const lease: WorkerWorktree = {
    leaseDir, worktreePath, primaryRoot: checkout.root, featureBranch: checkout.branch,
    featureHead, baseCommit: base, runId, taskId,
  };
  await writeFile(path.join(leaseDir, 'lease.json'), `${JSON.stringify(lease)}\n`, { flag: 'wx', mode: 0o600 });
  try {
    await git(checkout.root, ['worktree', 'add', '--detach', worktreePath, base]);
    await inspectWorkerWorktree(lease);
    const after = await primary(checkout.root, featureHead);
    if (after.branch !== checkout.branch) throw new Error('Primary branch moved during worktree creation');
    return lease;
  } catch (error) {
    throw new Error(`Worktree creation stopped; retained ${leaseDir} for inspection: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function validateLease(lease: WorkerWorktree): Promise<void> {
  const parent = path.dirname(lease.leaseDir);
  const stable = await leaseRoot();
  // Accept pre-M4.6 temporary leases while they still exist, so a saved
  // checkpoint can be inspected or released after upgrading.
  const legacy = await realpath(os.tmpdir());
  if ((!samePath(parent, stable) && !samePath(parent, legacy))
    || !path.basename(lease.leaseDir).startsWith('agentic-flow-worktree-')
    || !samePath(lease.worktreePath, path.join(lease.leaseDir, 'workspace'))
    || isWithin(lease.primaryRoot, lease.leaseDir)) {
    throw new Error('Invalid Flow worktree lease path');
  }
  const entry = await lstat(lease.leaseDir);
  if (!entry.isDirectory() || !samePath(await realpath(lease.leaseDir), lease.leaseDir)) {
    throw new Error('Flow worktree lease directory changed');
  }
  const manifest = path.join(lease.leaseDir, 'lease.json');
  try {
    if ((await stat(manifest)).size > 8192) throw new Error('oversized');
    const stored: unknown = JSON.parse(await readFile(manifest, 'utf8'));
    if (JSON.stringify(stored) !== JSON.stringify(lease)) throw new Error('mismatch');
  } catch {
    throw new Error('Flow worktree lease manifest is missing or changed');
  }
}

export async function inspectWorkerWorktree(lease: WorkerWorktree): Promise<{ head: string; detached: boolean; clean: boolean }> {
  await validateLease(lease);
  const workspace = await lstat(lease.worktreePath);
  if (!workspace.isDirectory() || !samePath(await realpath(lease.worktreePath), lease.worktreePath)) {
    throw new Error('Flow worktree path changed');
  }
  const top = await realpath(await git(lease.worktreePath, ['rev-parse', '--show-toplevel']));
  if (!samePath(top, lease.worktreePath)) throw new Error('Flow worktree root changed');
  const common = await realpath(path.resolve(lease.worktreePath, await git(lease.worktreePath, ['rev-parse', '--git-common-dir'])));
  const expectedCommon = await realpath(path.join(lease.primaryRoot, '.git'));
  if (!samePath(common, expectedCommon)) throw new Error('Flow worktree belongs to another repository');
  const changed = await git(lease.worktreePath, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']);
  return {
    head: await head(lease.worktreePath),
    detached: await branch(lease.worktreePath) === null,
    clean: changed.length === 0,
  };
}

// Only a detached, clean Flow-owned worktree at the expected commit can be
// removed. Dirty or failed workspaces stay available for inspection.
export async function releaseWorkerWorktree(lease: WorkerWorktree, expectedHead: string): Promise<void> {
  const expected = commitSchema.parse(expectedHead);
  const observed = await inspectWorkerWorktree(lease);
  if (!observed.detached) throw new Error('Flow worktree is no longer detached');
  if (observed.head !== expected) throw new Error('Flow worktree HEAD changed');
  if (!observed.clean) throw new Error('Flow worktree is not clean');
  await git(lease.primaryRoot, ['worktree', 'remove', lease.worktreePath]);
  await unlink(path.join(lease.leaseDir, 'lease.json'));
  await rmdir(lease.leaseDir);
}
