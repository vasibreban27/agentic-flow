import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import { createAdapter } from '../src/cli/providers.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import { configSchema } from '../src/core/contracts/schemas.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { defaultConfig, fixtureRepo, git, scriptedAdapter } from './helpers.js';
import type { Reply } from './helpers.js';

const plannedTask = {
  id: 'T1', title: 'Add the thing', kind: 'implement', role: 'developer', dependsOn: [], owns: ['src/thing.ts'],
  readFirst: [], acceptanceCriteria: ['It works'], checks: ['human-review'], risk: 'normal', tier: 'balanced',
};
// A model's answer: valid shape, but with identity fields Flow must not trust.
const modelPlan = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 2, id: 'chosen-by-model', goal: 'Ship the thing', baseCommit: 'b'.repeat(40),
  tasks: [plannedTask], decisions: [], ...over,
});
const planWith = (task: Record<string, unknown>) => modelPlan({ tasks: [{ ...plannedTask, ...task }] });

async function repo() {
  const root = await fixtureRepo();
  await runCli(['init'], root);
  return root;
}
const plan = (root: string, reply: Reply | ((request: AgentRequest) => Reply), id = 'demo', provider = 'claude') => {
  const requests: AgentRequest[] = [];
  const adapter = scriptedAdapter(request => typeof reply === 'function' ? reply(request) : reply, requests);
  return { requests, run: () => runCli(['plan', 'Ship the thing', '--provider', provider, '--id', id], root, { adapter: () => adapter }) };
};
const exists = (root: string, name: string) => new JsonStore(root).exists(name);

describe('flow plan with a real or injected provider', { timeout: 120_000 }, () => {
  it('overwrites schemaVersion, id and baseCommit with Flow-owned values and stores a draft', async () => {
    const root = await repo();
    const head = await git(root, ['rev-parse', 'HEAD']);
    const result = await plan(root, { output: modelPlan() }).run() as {
      plan: { id: string; baseCommit: string; schemaVersion: number }; state: { status: string; planId: string };
      usage: { inputTokens: null }; context: { estimatedTokens: number; omitted: string[]; overBudget: boolean };
    };
    expect(result.plan).toMatchObject({ id: 'demo', baseCommit: head, schemaVersion: 2 });
    expect(result.state).toMatchObject({ status: 'draft', planId: 'demo', baseCommit: head });
    expect(result.usage.inputTokens).toBeNull();
    expect(result.context.estimatedTokens).toBeGreaterThan(0);
    expect(result.context).toMatchObject({ omitted: [], overBudget: false });
    expect(result).not.toHaveProperty('demonstration');
    expect(await new JsonStore(root).read('plans/demo.json')).toEqual(result.plan);
    expect(await runCli(['status', 'demo'], root)).toHaveProperty('status', 'draft');
    expect(await git(root, ['status', '--porcelain'])).toBe('');
  });

  it('calls the planner read-only with the configured tier, no MCP and the plan schema', async () => {
    const root = await repo();
    const { requests, run } = plan(root, { output: modelPlan() });
    await run();
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request).toMatchObject({
      runId: 'demo', taskId: 'plan', role: 'planner', tier: 'advanced', access: 'read-only',
      allowedMcpServers: [], timeoutMs: 15 * 60_000,
    });
    expect(await realpath(request.cwd)).toBe(await realpath(root));
    expect(request.outputSchema).toHaveProperty('properties.tasks');
    expect(request.outputSchema).toHaveProperty('properties.baseCommit');
  });

  it('puts the goal verbatim and the Flow constraints in the prompt', async () => {
    const root = await repo();
    const head = await git(root, ['rev-parse', 'HEAD']);
    const requests: AgentRequest[] = [];
    const adapter = scriptedAdapter(() => ({ output: modelPlan() }), requests);
    await runCli(['plan', 'Ship passwd=letmein1 safely', '--provider', 'codex', '--id', 'demo'], root, { adapter: () => adapter });
    const { prompt } = requests[0]!;
    expect(prompt).toContain('# Goal\n\nShip passwd=letmein1 safely');
    expect(prompt).toContain('# Planning constraints');
    expect(prompt).toContain('"planId":"demo"');
    expect(prompt).toContain(`"baseCommit":"${head}"`);
    expect(prompt).toContain('"id":"human-review","evidence":"manual"');
    expect(prompt).toContain('"protectedBranches":["main"');
    expect(prompt).toContain('"maxTasks":256');
    expect(prompt).toContain('"kind":"spike"');
    expect(prompt).toContain('# Role');
  });

  it('passes the provider id and the loaded config to the factory', async () => {
    const root = await repo();
    const seen: string[] = [];
    const adapter = scriptedAdapter(() => ({ output: modelPlan() }));
    await runCli(['plan', 'Goal', '--provider', 'codex', '--id', 'demo'], root, {
      adapter: (id, config) => { seen.push(`${id}:${config.routing.planner}`); return adapter; },
    });
    expect(seen).toEqual(['codex:advanced']);
  });

  const invalid: [string, Record<string, unknown>, string][] = [
    ['an unknown check', planWith({ checks: ['nope'] }), 'Unknown check'],
    ['a kind and role violation', planWith({ kind: 'docs', role: 'planner' }), 'role planner is not allowed'],
    ['a protected path', planWith({ owns: ['.github/workflows/ci.yml'] }), 'Protected path'],
    ['an unsafe path', planWith({ owns: ['../outside.ts'] }), 'path'],
    ['a dependency cycle', planWith({ dependsOn: ['T1'] }), 'cycle'],
  ];
  it.each(invalid)('stores nothing for %s', async (_name, output, message) => {
    const root = await repo();
    await expect(plan(root, { output }).run()).rejects.toThrow(message);
    expect(await exists(root, 'plans/demo.json')).toBe(false);
    expect(await exists(root, 'state/demo.json')).toBe(false);
  });

  it('stores nothing when the planner fails or returns the wrong shape', async () => {
    const root = await repo();
    await expect(plan(root, { status: 'blocked', errorCode: 'TIMEOUT' }).run()).rejects.toThrow('Planner failed: blocked (TIMEOUT)');
    await expect(plan(root, { status: 'failed', errorCode: 'RATE_LIMIT' }).run()).rejects.toThrow('Planner failed: failed (RATE_LIMIT)');
    await expect(plan(root, { output: { tasks: 'not a plan' } }).run()).rejects.toThrow('Planner failed: failed (INVALID_OUTPUT)');
    await expect(plan(root, { status: 'cancelled' }).run()).rejects.toThrow('Planner failed: cancelled');
    expect(await exists(root, 'plans/demo.json')).toBe(false);
    expect(await exists(root, 'state/demo.json')).toBe(false);
  });

  it('accepts a directory written with one trailing slash, and nothing looser', async () => {
    const root = await repo();
    const result = await plan(root, { output: planWith({ owns: ['src/'], readFirst: ['tests/'] }) }).run() as { plan: { tasks: unknown[] } };
    expect(result.plan.tasks[0]).toMatchObject({ owns: ['src'], readFirst: ['tests'] });
    for (const owns of ['/', 'src//', '.git/', '../']) {
      await expect(plan(root, { output: planWith({ owns: [owns] }) }, 'other').run(), owns).rejects.toThrow();
    }
    expect(await exists(root, 'plans/other.json')).toBe(false);
  });

  it('refuses an existing plan id before calling the planner', async () => {
    const root = await repo();
    await plan(root, { output: modelPlan() }).run();
    const second = plan(root, { output: modelPlan() });
    await expect(second.run()).rejects.toThrow('already exists');
    expect(second.requests).toHaveLength(0);
  });

  it('reports an unconfigured provider and starts nothing', async () => {
    const root = await repo();
    for (const provider of ['claude', 'codex']) {
      await expect(runCli(['plan', 'Goal', '--provider', provider, '--id', 'demo'], root))
        .rejects.toThrow(`Provider ${provider} is not configured: add providers.${provider} to .flow/config.json`);
    }
    await expect(runCli(['plan', 'Goal', '--provider', 'gemini', '--id', 'demo'], root)).rejects.toThrow('Unknown provider: gemini');
    expect(await exists(root, 'plans/demo.json')).toBe(false);
  });

  it('keeps the fake demonstration fixture when nothing is injected', async () => {
    const root = await repo();
    const result = await runCli(['plan', 'Goal', '--provider', 'fake', '--id', 'demo'], root);
    expect(result).toMatchObject({ demonstration: true, plan: { id: 'demo', tasks: [{ id: 'T1' }] } });
    expect(result).not.toHaveProperty('context');
  });

  it('rejects a configuration whose provider settings are invalid', async () => {
    const root = await repo();
    const store = new JsonStore(root);
    await store.write('config.json', { ...defaultConfig(), providers: { claude: { executable: 'claude' } } });
    await expect(runCli(['plan', 'Goal', '--provider', 'claude', '--id', 'demo'], root)).rejects.toThrow();
    expect(await readFile(path.join(root, '.flow/config.json'), 'utf8')).toContain('"executable": "claude"');
  });
});

describe('createAdapter', () => {
  const abs = process.platform === 'win32' ? 'C:\\tools' : '/tools';
  const settings = {
    executable: `${abs}${path.sep}tool`, home: `${abs}${path.sep}home`, configDirectory: `${abs}${path.sep}cfg`,
    models: { economy: 'e-1', balanced: 'b-1', advanced: 'a-1' },
  };
  const config = (providers: unknown) => configSchema.parse({ ...defaultConfig(), providers });

  it('builds adapters only from configured settings and never starts a process', () => {
    expect(createAdapter('fake', config({}), [1]).id).toBe('fake');
    const configured = config({ claude: settings, codex: { ...settings, reviewedHookHashes: ['a'.repeat(64)] } });
    expect(createAdapter('claude', configured).id).toBe('claude');
    expect(createAdapter('codex', configured).id).toBe('codex');
    expect(() => createAdapter('claude', config({}))).toThrow('Provider claude is not configured: add providers.claude to .flow/config.json');
    expect(() => createAdapter('codex', configSchema.parse(defaultConfig()))).toThrow('Provider codex is not configured');
    expect(() => createAdapter('other', configured)).toThrow('Unknown provider: other');
  });
  it('reports a runtime refusal as cannot run here', () => {
    const wrapped = config({ claude: { ...settings, executable: `${abs}${path.sep}claude.cmd` } });
    expect(() => createAdapter('claude', wrapped)).toThrow(/^Provider claude cannot run here: /);
  });
});
