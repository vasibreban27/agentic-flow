#!/usr/bin/env node
// Creates one disposable Linux repository for a manually approved M3 live smoke.
// It never invokes a provider, installs a dependency or reads auth files.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../../dist/cli/app.js';
import { validateConfig } from '../../dist/core/policy/validate.js';

const name = process.argv[2];
const planProvider = process.argv[3];
const buildProvider = process.argv[4];
if (!/^[a-z][a-z0-9-]{0,62}$/.test(name ?? '') || process.platform !== 'linux'
  || !['claude', 'codex'].includes(planProvider) || !['claude', 'codex'].includes(buildProvider)
  || planProvider === buildProvider) {
  throw new Error('Usage on Linux: node scripts/m3-smoke/prepare.mjs <unique-run-name> <claude|codex> <codex|claude>');
}
const home = os.homedir();
const base = path.join(home, '.local/share/agentic-flow/m3-smoke');
const bin = path.join(home, '.local/share/agentic-flow/m0/toolchain-22.23.5-2.1.332-0.172.0/bin');
const root = path.join(base, 'runs', name);
const codexConfig = path.join(base, 'auth/codex');
const claudeConfig = path.join(home, '.local/share/agentic-flow/m0/auth/claude');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });

await mkdir(path.join(base, 'runs'), { recursive: true, mode: 0o700 });
await mkdir(codexConfig, { recursive: true, mode: 0o700 });
await mkdir(root, { mode: 0o700 }); // Refuse to overwrite an earlier run.
await writeFile(path.join(root, 'math.mjs'),
  "export function add(left, right) {\n  throw new Error('Implement add');\n}\n", { flag: 'wx' });
await writeFile(path.join(root, 'test.mjs'),
  "import { strict as assert } from 'node:assert';\nimport { add } from './math.mjs';\nassert.equal(add(2, 3), 5);\nassert.equal(add(-1, 1), 0);\n", { flag: 'wx' });
git('init', '--initial-branch=smoke');
git('config', 'user.name', 'Flow Smoke');
git('config', 'user.email', 'flow-smoke@example.invalid');
git('add', 'math.mjs', 'test.mjs');
git('commit', '-m', 'Initial disposable smoke fixture');
await runCli(['init'], root);
const configPath = path.join(root, '.flow/config.json');
const config = JSON.parse(await readFile(configPath, 'utf8'));
config.checks['node-test'] = {
  executable: path.join(bin, 'node'), args: ['test.mjs'], cwd: '.', timeoutSeconds: 30,
  evidence: { type: 'exit-code' },
};
config.execution.taskTimeoutMinutes = 5;
config.execution.maxAttemptsPerTask = 1;
config.providers = {
  claude: {
    executable: path.join(bin, 'claude'), home, configDirectory: claudeConfig,
    models: { economy: 'sonnet', balanced: 'sonnet', advanced: 'sonnet' },
  },
  codex: {
    executable: path.join(bin, 'codex'), home, configDirectory: codexConfig,
    models: { economy: 'gpt-6.2-sol', balanced: 'gpt-6.2-sol', advanced: 'gpt-6.2-sol' },
    reviewedHookHashes: [],
  },
};
await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { flag: 'w' });
await validateConfig(config, root);
console.log(JSON.stringify({ root, planProvider, buildProvider, check: 'node-test' }, null, 2));
