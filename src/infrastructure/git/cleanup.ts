import { lstat, realpath } from 'node:fs/promises';
import { runProcess } from '../process/runner.js';
import { inspectWorkerWorktree, listLeases, removeWorktree, samePath } from './worktrees.js';
import type { WorkerWorktree } from './worktrees.js';

export interface RetainedWorktree {
  path: string;
  planId: string;
  taskId: string;
  status: 'removable' | 'kept' | 'removed';
  reason: string;
  // Files Git ignores, such as caches. They are deleted together with the worktree.
  ignored: string[];
}
export interface CleanupReport {
  worktrees: RetainedWorktree[];
  // Lease directories Flow cannot judge: the repository is gone or the manifest is unreadable.
  orphaned: string[];
}

async function gitText(root: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ executable: 'git', args, cwd: root, timeoutMs: 30_000, maxOutputBytes: 256 * 1024 });
  if (result.reason !== 'exit' || result.exitCode !== 0) throw new Error(`git ${args[0] ?? ''} failed`);
  return result.stdout.trim();
}

// Integration cherry-picks worker commits, so their ids differ on the feature
// branch: compare patches. Merge commits have no patch id and count as not integrated.
async function isIntegrated(lease: WorkerWorktree, tip: string): Promise<boolean> {
  const branch = `refs/heads/${lease.featureBranch}`;
  await gitText(lease.primaryRoot, ['rev-parse', '--verify', '--quiet', `${branch}^{commit}`])
    .catch(() => { throw new Error(`Branch ${lease.featureBranch} no longer exists`); });
  if (await gitText(lease.primaryRoot, ['rev-list', '--merges', '--count', `${branch}..${tip}`]) !== '0') return false;
  const commits = await gitText(lease.primaryRoot, ['cherry', branch, tip]);
  return commits.split('\n').filter(Boolean).every(line => line.startsWith('- '));
}

// Removes nothing unless `remove` is set. Anything uncertain is kept with its reason.
export async function cleanWorktrees(
  root: string, isActive: (lease: WorkerWorktree) => Promise<boolean>, remove: boolean,
): Promise<CleanupReport> {
  const primaryRoot = await realpath(root);
  const { leases, unreadable } = await listLeases();
  const report: CleanupReport = { worktrees: [], orphaned: unreadable };
  for (const lease of leases) {
    if (!samePath(lease.primaryRoot, primaryRoot)) {
      const missing = await lstat(lease.primaryRoot).then(() => false, error => (error as NodeJS.ErrnoException).code === 'ENOENT');
      if (missing) report.orphaned.push(lease.leaseDir);
      continue;
    }
    const entry: RetainedWorktree = {
      path: lease.worktreePath, planId: lease.runId, taskId: lease.taskId, status: 'kept', reason: '', ignored: [],
    };
    report.worktrees.push(entry);
    try {
      const observed = await inspectWorkerWorktree(lease);
      entry.ignored = observed.ignored;
      if (await isActive(lease)) entry.reason = 'Its parallel wave is unfinished or stopped';
      else if (!observed.detached) entry.reason = 'A branch is checked out in it';
      else if (!observed.clean) entry.reason = 'It has uncommitted changes';
      else if (!await isIntegrated(lease, observed.head)) entry.reason = `It has commits that are not on ${lease.featureBranch}`;
      else {
        entry.status = 'removable';
        entry.reason = `Everything is on ${lease.featureBranch}`;
        if (remove) {
          await removeWorktree(lease);
          entry.status = 'removed';
        }
      }
    } catch (error) {
      entry.status = 'kept';
      entry.reason = error instanceof Error ? error.message : String(error);
    }
  }
  return report;
}
