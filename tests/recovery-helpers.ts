import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runCli } from '../src/cli/app.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import { planSchema } from '../src/core/contracts/schemas.js';
import type { Check, Config, State } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { saveState } from '../src/infrastructure/filesystem/journal.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { defaultConfig, fixtureRepo, git, samplePlan, scriptedAdapter, testNow } from './helpers.js';
import type { Reply } from './helpers.js';

// Passes only when src/one.ts says "good"; otherwise explains why on stderr, with a synthetic secret.
const script = `const text = require('fs').readFileSync('src/one.ts', 'utf8');
if (!text.includes('good')) { console.log('ran 1 test'); console.error('expected good, got ' + text.trim() + ' api_key=synth' + 'etic123'); process.exit(1); }`;
const unit: Check = { executable: process.execPath, args: ['-e', script], cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' } };
export const report = (taskId: string, over: Record<string, unknown> = {}): Reply => ({ output: {
  schemaVersion: 1, taskId, outcome: 'done', summary: 'done', filesClaimed: [], evidence: [], concerns: [],
  stopReason: null, blockerCode: null, ...over } });
export const finding = (severity: string) => ({ severity, file: 'src/one.ts', reason: 'division by zero', evidence: 'line 1' });
export const review = (...findings: unknown[]): Reply => ({ output: { schemaVersion: 1, taskId: 'demo', findings } });

export async function setup(respond: (request: AgentRequest, call: number, write: (text: string, file?: string) => Promise<void>) => Reply | Promise<Reply>,
  over: { config?: Partial<Config>; execution?: Partial<Config['execution']> } = {}) {
  const root = await fixtureRepo();
  await runCli(['init'], root);
  const store = new JsonStore(root);
  const base = defaultConfig();
  const config: Config = { ...base, checks: { ...base.checks, unit }, ...over.config, execution: { ...base.execution, ...over.execution } };
  await store.write('config.json', config);
  const head = await git(root, ['rev-parse', 'HEAD']);
  const plan = planSchema.parse({ ...samplePlan(), baseCommit: head,
    tasks: [{ ...samplePlan().tasks[0]!, owns: ['src/one.ts'], checks: ['unit'] }] });
  await store.write('plans/demo.json', plan);
  await saveState(store, 'demo', draftState(plan, config, testNow));
  await saveState(store, 'demo', approve(draftState(plan, config, testNow), plan, config, head, testNow));
  const requests: AgentRequest[] = [];
  const providers: string[] = [];
  const write = async (text: string, file = 'src/one.ts') => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  };
  const adapter = scriptedAdapter((request, call) => respond(request, call, write), requests);
  const flow = async (...args: string[]) => await runCli(args, root, {
    adapter: id => { providers.push(id); return adapter; } }) as Record<string, unknown>;
  const state = async () => await store.read('state/demo.json') as State;
  const log = async () => (await git(root, ['log', '--format=%s'])).split('\n');
  return { root, store, config, plan, requests, providers, write, flow, state, log };
}
