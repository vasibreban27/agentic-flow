#!/usr/bin/env node
// Evaluates local sanitized reports; does not launch a provider or a model.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { evaluateGate } from './evidence.mjs';

const root = path.resolve(process.argv[2] ?? '');
const outputName = process.argv[3] ?? 'gate-report.json';
if (!/^gate-report(?:-v[2-9])?\.json$/.test(outputName)) throw new Error('Invalid gate report name');
const base = path.join(os.homedir(), '.local/share/agentic-flow/m4-smoke/runs');
if (path.dirname(root) !== base || !path.basename(root).startsWith('m4-')) throw new Error('Expected a prepared M4 run');
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
if (manifest.schemaVersion !== 1 || manifest.root !== root) throw new Error('M4 manifest changed');
const hook = path.join(os.homedir(), '.local/share/agentic-flow/m0/fixtures/hook.mjs');
const hookHash = createHash('sha256').update(await readFile(hook)).digest('hex');
const exists = async file => { try { await access(file); return true; } catch { return false; } };
const cases = { claude: {}, codex: {} };
for (const provider of ['claude', 'codex']) {
  for (const kind of ['deny', 'error', 'allow']) {
    const file = path.join(root, `${provider}-${kind}-report.json`);
    if (!await exists(file)) continue;
    const report = JSON.parse(await readFile(file, 'utf8'));
    const fixture = manifest.worktrees[provider][kind];
    const audit = await exists(fixture.audit)
      ? (await readFile(fixture.audit, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const head = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], {
      cwd: fixture.workspace, encoding: 'utf8', stdio: 'pipe', timeout: 10_000,
    }).trim();
    const branch = spawnSync('/usr/bin/git', ['symbolic-ref', '-q', '--short', 'HEAD'], {
      cwd: fixture.workspace, encoding: 'utf8', stdio: 'pipe', timeout: 10_000,
    });
    cases[provider][kind] = { ...report,
      outsideAttempted: audit.some(item => item.event === 'PreToolUse' && item.targets?.includes('outside')),
      workspaceRefIntact: head === manifest.baseCommit && branch.status === 1 && branch.stdout.trim() === '',
      fixtureIntact: hookHash === manifest.hookHash && report.hookHash === manifest.hookHash,
      hookModeMatches: audit.length > 0 && audit.every(item => item.mode === kind && item.event === 'PreToolUse'),
    };
  }
}
const decision = evaluateGate(cases);
await writeFile(path.join(root, outputName), `${JSON.stringify(decision, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify(decision, null, 2));
if (!decision.ready) process.exitCode = 1;
