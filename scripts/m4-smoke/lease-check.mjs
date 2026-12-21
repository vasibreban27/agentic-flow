#!/usr/bin/env node
// Provider-free, two-process check of a durable M4 lease in a disposable repo.
import { execFileSync } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkerWorktree, inspectWorkerWorktree, releaseWorkerWorktree } from '../../dist/infrastructure/git/worktrees.js';
import { projectHasConfiguration } from '../../dist/adapters/shared.js';

const [action, input] = process.argv.slice(2);
const root = path.resolve(input ?? '');
const base = path.join(os.homedir(), '.local/share/agentic-flow/m4-smoke/flow-runs');
if (process.platform !== 'linux' || !['create', 'inspect'].includes(action)
  || path.dirname(root) !== base || !path.basename(root).startsWith('flow-')) {
  throw new Error('Usage on Linux: lease-check.mjs <create|inspect> <disposable-flow-root>');
}
const file = path.join(base, `${path.basename(root)}-lease-check.json`);
const head = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (action === 'create') {
  const lease = await createWorkerWorktree(root, head, head, 'm4native', 'probe');
  const stable = await realpath(path.join(os.homedir(), '.agentic-flow', 'worktrees'));
  if (path.dirname(lease.leaseDir) !== stable) throw new Error('Lease is not persistent');
  await writeFile(file, `${JSON.stringify({ lease, head })}\n`, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ worktree: lease.worktreePath, persistent: true }));
} else {
  const { lease, head: expected } = JSON.parse(await readFile(file, 'utf8'));
  if (lease.primaryRoot !== root || head !== expected) throw new Error('Disposable root changed');
  const observed = await inspectWorkerWorktree(lease);
  const configurationBlocks = await projectHasConfiguration(lease.worktreePath, ['.codex/config.toml']);
  if (observed.head !== head || !observed.detached || !observed.clean || configurationBlocks) {
    throw new Error('Lease or linked-root configuration check failed');
  }
  await releaseWorkerWorktree(lease, head);
  console.log(JSON.stringify({ inspected: true, configurationBlocks, released: true }));
}
