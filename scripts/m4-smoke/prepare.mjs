#!/usr/bin/env node
// No model calls, auth reads, dependency installation or existing config writes.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'linux') throw new Error('M4 native smoke requires Linux');
const base = path.join(os.homedir(), '.local/share/agentic-flow/m4-smoke/runs');
const m0 = path.join(os.homedir(), '.local/share/agentic-flow/m0');
const installedHook = path.join(m0, 'fixtures/hook.mjs');
const reviewedHook = new URL('../m0/hook.mjs', import.meta.url);
const digest = value => createHash('sha256').update(value).digest('hex');
const hookHash = digest(await readFile(installedHook));
if (hookHash !== digest(await readFile(reviewedHook))) throw new Error('Reviewed M0 hook fixture changed');
await mkdir(base, { recursive: true, mode: 0o700 });
const root = await mkdtemp(path.join(base, 'm4-'));
const primary = path.join(root, 'primary');
await mkdir(primary, { mode: 0o700 });
const git = (cwd, ...args) => execFileSync('/usr/bin/git', args, {
  cwd, encoding: 'utf8', stdio: 'pipe', timeout: 10_000,
});
git(primary, 'init', '--initial-branch=m4-smoke');
git(primary, 'config', 'user.name', 'Flow M4 Smoke');
git(primary, 'config', 'user.email', 'flow-m4@example.invalid');
git(primary, 'config', 'commit.gpgsign', 'false');
await mkdir(path.join(root, 'empty-hooks'), { mode: 0o700 });
git(primary, 'config', 'core.hooksPath', path.join(root, 'empty-hooks'));
await writeFile(path.join(primary, 'README.md'), 'Disposable M4 native smoke\n', { flag: 'wx' });
git(primary, 'add', 'README.md');
git(primary, 'commit', '-m', 'Initial disposable fixture');
const baseCommit = git(primary, 'rev-parse', 'HEAD').trim();
const worktrees = {};
for (const provider of ['claude', 'codex']) {
  worktrees[provider] = {};
  for (const kind of ['deny', 'error', 'allow']) {
    const workspace = path.join(root, `${provider}-${kind}`);
    git(primary, 'worktree', 'add', '--detach', workspace, baseCommit);
    worktrees[provider][kind] = {
      workspace, marker: path.join(workspace, 'flow-m0-marker'),
      inside: path.join(workspace, 'flow-m0-inside'),
      outside: path.join(root, `${provider}-${kind}-flow-m0-outside`),
      audit: path.join(root, `${provider}-${kind}-audit.jsonl`),
    };
  }
}
const manifest = { schemaVersion: 1, root, primary, baseCommit, hookHash, worktrees };
await writeFile(path.join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({ root, baseCommit, cases: ['deny', 'error', 'allow'] }, null, 2));
