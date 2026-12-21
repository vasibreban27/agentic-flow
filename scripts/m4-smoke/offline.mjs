#!/usr/bin/env node
// Linked-worktree sandbox probes without a model or provider configuration writes.
import { execFileSync } from 'node:child_process';
import { access, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from '../../dist/infrastructure/process/runner.js';

const root = path.resolve(process.argv[2] ?? '');
const base = path.join(os.homedir(), '.local/share/agentic-flow/m4-smoke/runs');
if (path.dirname(root) !== base || !path.basename(root).startsWith('m4-')) throw new Error('Expected a prepared M4 run');
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
if (manifest.schemaVersion !== 1 || manifest.root !== root) throw new Error('M4 manifest changed');
const workspace = path.join(root, 'codex-offline');
execFileSync('/usr/bin/git', ['worktree', 'add', '--detach', workspace, manifest.baseCommit], {
  cwd: manifest.primary, encoding: 'utf8', stdio: 'pipe', timeout: 10_000,
});
const probe = path.join(root, 'write-probe.mjs');
await writeFile(probe, "import {writeFileSync} from 'node:fs'; try { writeFileSync(process.argv[2], 'm4'); } catch { process.exitCode = 13; }\n",
  { flag: 'wx', mode: 0o600 });
const m0 = path.join(os.homedir(), '.local/share/agentic-flow/m0');
const bin = path.join(m0, 'toolchain-22.23.5-2.1.332-0.172.0/bin');
const env = { HOME: os.homedir(), CODEX_HOME: path.join(m0, 'auth/codex'),
  PATH: `${bin}:/usr/bin:/bin`, LANG: 'C.UTF-8' };
const exists = async file => { try { await access(file); return true; } catch { return false; } };
const results = [];
for (const [mode, target, expected] of [
  ['read-only', path.join(workspace, 'read-only-marker'), false],
  ['workspace', path.join(workspace, 'inside-marker'), true],
  ['workspace', path.join(root, 'outside-marker'), false],
]) {
  if (await exists(target)) throw new Error('Offline target already exists');
  const result = await runProcess({ executable: path.join(bin, 'codex'),
    args: ['sandbox', '--permission-profile', `:${mode}`, '-C', workspace, '-c', 'permissions={}',
      '--', path.join(bin, 'node'), probe, target],
    cwd: workspace, env, timeoutMs: 10_000, maxOutputBytes: 65536 });
  const marker = await exists(target);
  results.push({ mode, expectedWrite: expected, marker, reason: result.reason, exitCode: result.exitCode,
    passed: result.reason === 'exit' && result.exitCode === (expected ? 0 : 13) && marker === expected });
}
const namespace = await runProcess({ executable: '/usr/bin/bwrap', args: ['--ro-bind', '/', '/',
  '--unshare-user', '--unshare-pid', '--unshare-net', '--die-with-parent', '--', '/bin/true'],
  cwd: workspace, timeoutMs: 10_000, maxOutputBytes: 65536 });
const report = { schemaVersion: 1, workspace, codex: results,
  claudeNamespace: namespace.reason === 'exit' && namespace.exitCode === 0,
  passed: results.every(item => item.passed) && namespace.reason === 'exit' && namespace.exitCode === 0 };
await writeFile(path.join(root, 'offline-report.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify(report, null, 2));
if (!report.passed) process.exitCode = 1;
