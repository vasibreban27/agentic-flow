#!/usr/bin/env node
// Disposable one-task Flow acceptance of the linked-root adapter path.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../../dist/cli/app.js';
import { defaultConfig } from '../../dist/core/contracts/schemas.js';
import { approve, draftState } from '../../dist/core/state/approval.js';
import { saveState } from '../../dist/infrastructure/filesystem/journal.js';
import { JsonStore } from '../../dist/infrastructure/filesystem/json-store.js';
import { createAdapter } from '../../dist/cli/providers.js';

const [action, input, approval] = process.argv.slice(2);
if (process.platform !== 'linux' || !['prepare', 'probe', 'build'].includes(action)) {
  throw new Error('Usage on Linux: flow.mjs prepare <claude|codex> | probe <root> | build <root> --approve-live');
}
const base = path.join(os.homedir(), '.local/share/agentic-flow/m4-smoke/flow-runs');
const bin = path.join(os.homedir(), '.local/share/agentic-flow/m0/toolchain-22.23.5-2.1.332-0.172.0/bin');
const git = (root, ...args) => execFileSync('/usr/bin/git', args, {
  cwd: root, encoding: 'utf8', stdio: 'pipe', timeout: 10_000,
}).trim();
if (action === 'prepare') {
  if (!['claude', 'codex'].includes(input)) throw new Error('Choose claude or codex');
  if (approval !== undefined && approval !== 'two') throw new Error('Prepare accepts only the optional two-task fixture');
  const pair = approval === 'two';
  await mkdir(base, { recursive: true, mode: 0o700 });
  const root = await mkdtemp(path.join(base, `flow-${input}-`));
  git(root, 'init', '--initial-branch=m4-smoke');
  git(root, 'config', 'user.name', 'Flow M4 Smoke');
  git(root, 'config', 'user.email', 'flow-m4@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  await mkdir(path.join(root, 'empty-hooks'), { mode: 0o700 });
  git(root, 'config', 'core.hooksPath', path.join(root, 'empty-hooks'));
  await writeFile(path.join(root, 'README.md'), 'Disposable Flow M4 acceptance\n', { flag: 'wx' });
  await writeFile(path.join(root, 'math.mjs'), "export function add() { throw new Error('Implement add'); }\n", { flag: 'wx' });
  await writeFile(path.join(root, 'test.mjs'), "import {strict as assert} from 'node:assert'; import {add} from './math.mjs'; assert.equal(add(2, 3), 5); assert.equal(add(-1, 1), 0);\n", { flag: 'wx' });
  if (pair) {
    await writeFile(path.join(root, 'message.mjs'), "export function message() { throw new Error('Implement message'); }\n", { flag: 'wx' });
    await writeFile(path.join(root, 'test-message.mjs'), "import {strict as assert} from 'node:assert'; import {message} from './message.mjs'; assert.equal(message(), 'ready');\n", { flag: 'wx' });
  }
  git(root, 'add', 'README.md', 'math.mjs', 'test.mjs', ...(pair ? ['message.mjs', 'test-message.mjs'] : []));
  git(root, 'commit', '-m', 'Initial disposable fixture');
  const commit = git(root, 'rev-parse', 'HEAD');
  await runCli(['init'], root);
  const store = new JsonStore(root);
  const config = defaultConfig();
  config.execution.maxParallel = 2;
  config.execution.maxAgentCalls = pair ? 2 : 1;
  config.execution.maxAttemptsPerTask = 1;
  config.execution.taskTimeoutMinutes = 2;
  config.checks['node-test'] = { executable: path.join(bin, 'node'), args: ['test.mjs'], cwd: '.', timeoutSeconds: 30,
    evidence: { type: 'exit-code' } };
  if (pair) config.checks['message-test'] = { executable: path.join(bin, 'node'), args: ['test-message.mjs'],
    cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' } };
  config.providers = input === 'claude' ? { claude: { executable: path.join(bin, 'claude'), home: os.homedir(),
    configDirectory: path.join(os.homedir(), '.local/share/agentic-flow/m0/auth/claude'),
    models: { economy: 'sonnet', balanced: 'sonnet', advanced: 'sonnet' } } }
    : { codex: { executable: path.join(bin, 'codex'), home: os.homedir(),
      configDirectory: path.join(os.homedir(), '.local/share/agentic-flow/m3-smoke/auth/codex'),
      models: { economy: 'gpt-6.2-sol', balanced: 'gpt-6.2-sol', advanced: 'gpt-6.2-sol' },
      reviewedHookHashes: [] } };
  await store.write('config.json', config);
  const plan = { schemaVersion: 2, id: 'm4native', goal: 'Implement addition in the disposable fixture', baseCommit: commit,
    decisions: [], tasks: [{ id: 'T1', title: 'Implement add', kind: 'implement', role: 'developer', dependsOn: [],
      owns: ['math.mjs'], readFirst: ['math.mjs', 'test.mjs'],
      acceptanceCriteria: ['The two examples in test.mjs pass'], checks: ['node-test'], risk: 'normal', tier: 'balanced' },
    ...(pair ? [{ id: 'T2', title: 'Implement message', kind: 'implement', role: 'developer', dependsOn: [],
      owns: ['message.mjs'], readFirst: ['message.mjs', 'test-message.mjs'],
      acceptanceCriteria: ['test-message.mjs passes'], checks: ['message-test'], risk: 'normal', tier: 'balanced' }] : [])] };
  await store.write('plans/m4native.json', plan);
  const now = new Date().toISOString();
  const draft = draftState(plan, config, now);
  await saveState(store, plan.id, draft);
  await saveState(store, plan.id, approve(draft, plan, config, commit, now));
  await writeFile(path.join(path.dirname(root), `${path.basename(root)}.json`), `${JSON.stringify({ root, provider: input, baseCommit: commit, pair })}\n`,
    { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ root, provider: input, baseCommit: commit, pair }, null, 2));
} else {
  const root = path.resolve(input ?? '');
  if (path.dirname(root) !== base || !path.basename(root).startsWith('flow-')) throw new Error('Expected a prepared Flow M4 run');
  const manifest = JSON.parse(await readFile(path.join(base, `${path.basename(root)}.json`), 'utf8'));
  if (manifest.root !== root || !['claude', 'codex'].includes(manifest.provider)) throw new Error('Flow M4 manifest changed');
  const store = new JsonStore(root);
  const config = await store.read('config.json');
  if (action === 'probe') {
    console.log(JSON.stringify({ provider: manifest.provider, capabilities: await createAdapter(manifest.provider, config).probe() }, null, 2));
  } else {
    if (approval !== '--approve-live') throw new Error('Live build requires --approve-live');
    if (git(root, 'rev-parse', 'HEAD') !== manifest.baseCommit || git(root, 'status', '--porcelain') !== '') {
      throw new Error('Disposable feature checkout changed before build');
    }
    const reservation = await open(path.join(base, `${path.basename(root)}.reserved`), 'wx', 0o600);
    await reservation.close();
    const result = await runCli(['build', 'm4native', '--provider', manifest.provider, '--parallel', '2'], root);
    const head = git(root, 'rev-parse', 'HEAD');
    const changed = git(root, 'diff', '--name-only', manifest.baseCommit, head).split('\n').filter(Boolean);
    const wave = await store.read('waves/m4native.json');
    const report = { provider: manifest.provider, status: result.status, headMoved: head !== manifest.baseCommit,
      clean: git(root, 'status', '--porcelain') === '', changed, tasks: result.tasks.map(task => ({ id: task.id, status: task.status })),
      workers: wave.workers.map(worker => ({ taskId: worker.taskId, separateRoot: worker.lease.worktreePath !== root,
        commit: worker.commit, status: worker.status })),
      integrationOrder: wave.integration?.integrated.map(item => item.taskId) ?? [] };
    await writeFile(path.join(base, `${path.basename(root)}-report.json`), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'built' || !report.clean
      || changed.join(',') !== (manifest.pair ? 'math.mjs,message.mjs' : 'math.mjs')) process.exitCode = 1;
  }
}
