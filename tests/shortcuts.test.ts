import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import type { Check } from '../src/core/contracts/schemas.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { defaultConfig, fixtureRepo, scriptedAdapter } from './helpers.js';

const unit: Check = {
  executable: process.execPath, args: ['-e', 'process.exit(0)'], cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' },
};
const task = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: id, kind: 'implement', role: 'developer', dependsOn: [], owns: [`src/${id}.ts`], readFirst: [],
  acceptanceCriteria: ['It works'], checks: ['unit'], risk: 'normal', tier: 'balanced', ...over,
});
async function setup(tasks: unknown[], withCheck = true) {
  const root = await fixtureRepo();
  await runCli(['init'], root);
  const store = new JsonStore(root);
  if (withCheck) await store.write('config.json', { ...defaultConfig(), checks: { ...defaultConfig().checks, unit } });
  const requests: AgentRequest[] = [];
  const adapter = scriptedAdapter(() => ({ output: {
    schemaVersion: 2, id: 'x', goal: 'g', baseCommit: 'b'.repeat(40), decisions: [], tasks } }), requests);
  const run = (command: string) => runCli([command, 'Crash on empty input', '--provider', 'claude', '--id', 'demo'], root, { adapter: () => adapter });
  return { root, store, requests, run };
}

describe('flow debug and flow refactor', { timeout: 120_000 }, () => {
  it('stores a one-task debug draft that still needs approval', async () => {
    const h = await setup([task('T1')]);
    expect(await h.run('debug')).toMatchObject({ plan: { id: 'demo' }, state: { status: 'draft', approval: null } });
    const { prompt, access } = h.requests[0]!;
    expect(access).toBe('read-only');
    expect(prompt).toContain('# Goal\n\nCrash on empty input');
    expect(prompt).toContain('# Debug');
    expect(prompt).toContain('regression test that fails before the fix');
    expect(prompt).toContain('"maxTasks":1');
    expect(prompt).not.toContain('"kind":"docs"');
    expect(prompt).toContain('"id":"unit"');
    expect(prompt).not.toContain('human-review');
    expect(await runCli(['usage', 'demo'], h.root)).toMatchObject({ calls: 1, phases: { plan: 1 } });
  });

  it('still offers manual checks to flow plan, with the cost of using one', async () => {
    const h = await setup([task('T1')]);
    await h.run('plan');
    expect(h.requests[0]!.prompt).toContain('human-review');
    expect(h.requests[0]!.prompt).toContain('verify waits until a person attests it');
  });

  it('uses the refactor skill and allows a few tasks', async () => {
    const h = await setup([task('T1'), task('T2', { dependsOn: ['T1'] })]);
    expect(await h.run('refactor')).toMatchObject({ state: { status: 'draft' } });
    expect(h.requests[0]!.prompt).toContain('# Refactor');
    expect(h.requests[0]!.prompt).toContain('"maxTasks":4');
  });

  it.each([
    ['debug', [task('T1'), task('T2')], 'at most 1'],
    ['refactor', ['T1', 'T2', 'T3', 'T4', 'T5'].map(id => task(id)), 'at most 4'],
    ['debug', [task('T1', { kind: 'docs' })], 'only implement'],
    ['refactor', [task('T1', { checks: ['human-review'] })], 'process check'],
  ] as [string, unknown[], string][])('refuses an oversized or unproven %s plan and stores nothing', async (command, tasks, message) => {
    const h = await setup(tasks);
    await expect(h.run(command)).rejects.toThrow(message);
    expect(await h.store.exists('plans/demo.json')).toBe(false);
    expect(await h.store.exists('state/demo.json')).toBe(false);
  });

  it('needs a process check, a real provider and complete arguments before any call', async () => {
    const h = await setup([task('T1')], false);
    await expect(h.run('debug')).rejects.toThrow('needs at least one process check');
    expect(h.requests).toHaveLength(0);
    await expect(runCli(['debug', 'x', '--provider', 'fake', '--id', 'demo'], h.root)).rejects.toThrow('real provider');
    await expect(runCli(['debug', 'x', '--provider', 'claude'], h.root)).rejects.toThrow('Usage: flow debug <problem>');
    await expect(runCli(['refactor', 'x'], h.root)).rejects.toThrow('Usage: flow refactor <goal>');
  });
});
