import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { commitSchema, idSchema } from '../../core/contracts/schemas.js';
import { confinedPath, isWithin } from '../../core/policy/paths.js';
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
  // Approved dependency directories symlinked from the primary checkout.
  links?: string[];
}

const leaseSchema = z.strictObject({
  leaseDir: z.string(), worktreePath: z.string(), primaryRoot: z.string(), featureBranch: z.string(),
  featureHead: commitSchema, baseCommit: commitSchema, runId: idSchema, taskId: idSchema,
  links: z.array(z.string()).optional(),
});

async function git(root: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ executable: 'git', args, cwd: root, timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
  if (result.reason !== 'exit' || result.exitCode !== 0) {
    throw new Error(`git ${args[0] ?? ''} failed (${result.reason}${result.exitCode === null ? '' : ` ${result.exitCode}`})`);
  }
  return result.stdout.trim();
}

export function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

// Dependencies are never installed or copied. A link must name an existing
// directory that Git ignores, so no tracked content can hide behind it.
async function assertLinkable(root: string, link: string): Promise<void> {
  const source = await confinedPath(root, link);
  const entry = await lstat(source).catch(() => null);
  if (!entry?.isDirectory()) throw new Error(`Worktree link ${link} is not a directory in the primary checkout; install dependencies first`);
  try { await git(root, ['check-ignore', '-q', '--', link]); }
  catch { throw new Error(`Worktree link ${link} must be ignored by Git`); }
}
export function withoutLinks(lease: WorkerWorktree, files: readonly string[]): string[] {
  const links = lease.links ?? [];
  return files.filter(file => !links.some(link => file === link || file.startsWith(`${link}/`)));
}
async function assertLinks(lease: WorkerWorktree): Promise<void> {
  for (const link of lease.links ?? []) {
    const target = path.join(lease.worktreePath, link);
    const intact = (await lstat(target).catch(() => null))?.isSymbolicLink()
      && samePath(await realpath(target), await realpath(path.join(lease.primaryRoot, link)));
    if (!intact) throw new Error(`Worktree link ${link} changed`);
  }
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
  links: readonly string[] = [],
): Promise<WorkerWorktree> {
  const featureHead = commitSchema.parse(expectedFeatureHead);
  const base = commitSchema.parse(baseCommit);
  idSchema.parse(runId);
  idSchema.parse(taskId);
  const checkout = await primary(primaryRoot, featureHead);
  await git(checkout.root, ['cat-file', '-e', `${base}^{commit}`]);
  for (const link of links) await assertLinkable(checkout.root, link);

  const leaseDir = await mkdtemp(path.join(await leaseRoot(), 'agentic-flow-worktree-'));
  const worktreePath = path.join(leaseDir, 'workspace');
  if (isWithin(checkout.root, leaseDir)) throw new Error(`Worktree lease is inside the primary checkout: ${leaseDir}`);
  const lease: WorkerWorktree = {
    leaseDir, worktreePath, primaryRoot: checkout.root, featureBranch: checkout.branch,
    featureHead, baseCommit: base, runId, taskId, ...(links.length === 0 ? {} : { links: [...links] }),
  };
  await writeFile(path.join(leaseDir, 'lease.json'), `${JSON.stringify(lease)}\n`, { flag: 'wx', mode: 0o600 });
  try {
    await git(checkout.root, ['worktree', 'add', '--detach', worktreePath, base]);
    for (const link of links) {
      const target = await confinedPath(worktreePath, link);
      await mkdir(path.dirname(target), { recursive: true });
      await symlink(path.join(checkout.root, link), target, process.platform === 'win32' ? 'junction' : 'dir');
    }
    await inspectWorkerWorktree(lease);
    const after = await primary(checkout.root, featureHead);
    if (after.branch !== checkout.branch) throw new Error('Primary branch moved during worktree creation');
    return lease;
  } catch (error) {
    throw new Error(`Worktree creation stopped; retained ${leaseDir} for inspection: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// Every lease Flow still keeps, for any repository. Contents are checked again before use.
export async function listLeases(): Promise<{ leases: WorkerWorktree[]; unreadable: string[] }> {
  const root = await leaseRoot();
  const leases: WorkerWorktree[] = [];
  const unreadable: string[] = [];
  for (const name of (await readdir(root)).sort()) {
    if (!name.startsWith('agentic-flow-worktree-')) continue;
    const leaseDir = path.join(root, name);
    try {
      const manifest = path.join(leaseDir, 'lease.json');
      if ((await stat(manifest)).size > 8192) throw new Error('oversized');
      const stored: unknown = JSON.parse(await readFile(manifest, 'utf8'));
      const { links, ...lease } = leaseSchema.parse(stored);
      if (!samePath(lease.leaseDir, leaseDir)) throw new Error('mismatch');
      leases.push({ ...lease, ...(links === undefined ? {} : { links }) });
    } catch { unreadable.push(leaseDir); }
  }
  return { leases, unreadable };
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

// `clean` ignores what Git ignores: checks may leave caches behind. `pristine`
// also rejects ignored files and is required before dispatch and before cleanup.
export async function inspectWorkerWorktree(
  lease: WorkerWorktree,
): Promise<{ head: string; detached: boolean; clean: boolean; pristine: boolean; ignored: string[] }> {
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
  await assertLinks(lease);
  const status = await git(lease.worktreePath, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']);
  // Flow only needs to know whether anything changed. A rename's second token has
  // no status prefix, but its first token already makes the tree unclean.
  const entries = status.split('\0').filter(Boolean);
  const paths = (ignored: boolean) => withoutLinks(lease,
    entries.filter(entry => entry.startsWith('!! ') === ignored).map(entry => entry.slice(3)));
  const clean = paths(false).length === 0;
  const ignored = paths(true);
  return {
    head: await head(lease.worktreePath),
    detached: await branch(lease.worktreePath) === null,
    clean,
    pristine: clean && ignored.length === 0,
    ignored,
  };
}

// Only a detached, clean Flow-owned worktree at the expected commit can be
// removed. Dirty or failed workspaces stay available for inspection.
export async function releaseWorkerWorktree(lease: WorkerWorktree, expectedHead: string): Promise<void> {
  const expected = commitSchema.parse(expectedHead);
  const observed = await inspectWorkerWorktree(lease);
  if (!observed.detached) throw new Error('Flow worktree is no longer detached');
  if (observed.head !== expected) throw new Error('Flow worktree HEAD changed');
  if (!observed.pristine) throw new Error('Flow worktree is not clean');
  await removeWorktree(lease);
}

// The caller has inspected the lease. Git still refuses modified and untracked files.
export async function removeWorktree(lease: WorkerWorktree): Promise<void> {
  // Unlink only: the linked directory belongs to the primary checkout.
  for (const link of lease.links ?? []) await unlink(path.join(lease.worktreePath, link));
  await git(lease.primaryRoot, ['worktree', 'remove', lease.worktreePath]);
  await unlink(path.join(lease.leaseDir, 'lease.json'));
  await rmdir(lease.leaseDir);
}
