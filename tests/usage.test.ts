import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import type { Config, Usage } from '../src/core/contracts/schemas.js';
import { unknownUsage } from '../src/core/contracts/schemas.js';
import { summarizeUsage } from '../src/core/usage/summary.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { CallLedger, readLedger } from '../src/infrastructure/filesystem/usage-ledger.js';
import { defaultConfig, fixtureRepo, git, scriptedAdapter, tempRoot, testNow } from './helpers.js';
import type { Reply } from './helpers.js';

const usage = (over: Partial<Usage>): Usage => ({ ...unknownUsage, ...over });
const request = (over: Partial<AgentRequest> = {}): AgentRequest => ({
  runId: 'demo', taskId: 'T1', role: 'developer', tier: 'balanced', cwd: '.', prompt: '', outputSchema: {},
  access: 'workspace-write', timeoutMs: 1000, allowedMcpServers: [], ...over,
});
const signal = new AbortController().signal;
const withCalls = (maxAgentCalls: number): Config => ({
  ...defaultConfig(), execution: { ...defaultConfig().execution, maxAgentCalls },
});
async function ledger(maxAgentCalls = 12) {
  const store = new JsonStore(await tempRoot());
  return { store, calls: new CallLedger(store, 'demo', withCalls(maxAgentCalls), () => testNow) };
}

describe('call ledger', () => {
  it('reserves a call before dispatch and records its outcome and usage', async () => {
    const { store, calls } = await ledger();
    const during: string[] = [];
    const metered = calls.meter(scriptedAdapter(async () => {
      during.push((await readLedger(store, 'demo')).entries[0]!.outcome);
      return { usage: usage({ inputTokens: 5, outputTokens: 2 }), durationMs: 7 };
    }), 'claude');
    await metered.execute(request(), signal);
    expect(during).toEqual(['started']);
    expect((await readLedger(store, 'demo')).entries).toMatchObject([{
      seq: 0, phase: 'task', taskId: 'T1', provider: 'claude', model: null, outcome: 'ok', durationMs: 7,
      usage: { inputTokens: 5, outputTokens: 2, cachedInputTokens: null },
    }]);
  });

  it('records concurrent calls without losing one, and refuses calls above the cap', async () => {
    const { store, calls } = await ledger(2);
    let dispatched = 0;
    const metered = calls.meter(scriptedAdapter(() => { dispatched += 1; return {}; }), 'codex');
    const results = await Promise.all(['T1', 'T2', 'T3'].map(taskId => metered.execute(request({ taskId }), signal)));
    expect(dispatched).toBe(2);
    expect(results.map(result => result.status).sort()).toEqual(['blocked', 'ok', 'ok']);
    expect(results.find(result => result.status === 'blocked')?.errorCode).toBe('POLICY_DENIED');
    expect((await readLedger(store, 'demo')).entries.map(entry => entry.outcome)).toEqual(['ok', 'ok']);
  });

  it('records a throwing adapter as failed and distrusts malformed usage', async () => {
    const { store, calls } = await ledger();
    await expect(calls.meter(scriptedAdapter(() => { throw new Error('boom'); }), 'claude').execute(request(), signal)).rejects.toThrow('boom');
    await calls.meter(scriptedAdapter(() => ({ usage: { inputTokens: -1 } as unknown as Usage })), 'claude').execute(request(), signal);
    const { entries } = await readLedger(store, 'demo');
    expect(entries.map(entry => entry.outcome)).toEqual(['failed', 'ok']);
    expect(entries[1]!.usage).toEqual(unknownUsage);
  });

  it('fails closed on a corrupt ledger without calling the provider', async () => {
    const { store, calls } = await ledger();
    await store.write('usage/demo.json', { schemaVersion: 1, planId: 'demo', entries: [{}] });
    let called = false;
    await expect(calls.meter(scriptedAdapter(() => { called = true; return {}; }), 'claude').execute(request(), signal)).rejects.toThrow();
    expect(called).toBe(false);
  });
});

it('summarizes per provider, keeps unknown fields null and shows partial coverage', async () => {
  const { store, calls } = await ledger();
  await calls.meter(scriptedAdapter(() => ({ usage: usage({ inputTokens: 10, outputTokens: 1, estimatedCostUsd: 0.5 }) })), 'claude')
    .execute(request({ role: 'planner', taskId: 'plan' }), signal);
  await calls.meter(scriptedAdapter((_, call) => ({ usage: call === 1 ? usage({ inputTokens: 100, outputTokens: 3 }) : unknownUsage })), 'codex')
    .execute(request(), signal);
  await calls.meter(scriptedAdapter(() => ({ status: 'failed', errorCode: 'TIMEOUT' })), 'codex').execute(request(), signal);
  const summary = summarizeUsage(await readLedger(store, 'demo'), 12);
  expect(summary).toMatchObject({
    calls: 3, maxAgentCalls: 12, coverage: 'partial', callsWithTokens: 2,
    phases: { plan: 1, task: 2 }, outcomes: { ok: 2, failed: 1 },
  });
  expect(summary.providers[0]).toMatchObject({ provider: 'claude', inputTokens: { total: 10, reportedBy: 1 }, estimatedCostUsd: { total: 0.5, reportedBy: 1 } });
  expect(summary.providers[1]).toMatchObject({ provider: 'codex', calls: 2, inputTokens: { total: 100, reportedBy: 1 }, estimatedCostUsd: { total: null, reportedBy: 0 } });
  expect(summary).not.toHaveProperty('inputTokens');
});

describe('flow usage and the call limit through runCli', { timeout: 120_000 }, () => {
  const report = (taskId: string): Reply => ({ output: {
    schemaVersion: 1, taskId, outcome: 'done', summary: 'done', filesClaimed: [], evidence: [], concerns: [],
    stopReason: null, blockerCode: null,
  } });
  async function planned(maxAgentCalls: number) {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    const pass = { executable: process.execPath, args: ['-e', 'process.exit(0)'], cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' as const } };
    await new JsonStore(root).write('config.json', { ...withCalls(maxAgentCalls), checks: { pass } });
    const base = await git(root, ['rev-parse', 'HEAD']);
    const task = (id: string) => ({
      id, title: id, kind: 'implement', role: 'developer', dependsOn: [], owns: [`src/${id}.txt`], readFirst: [],
      acceptanceCriteria: ['exists'], checks: ['pass'], risk: 'normal', tier: 'balanced',
    });
    const deps = { adapter: () => scriptedAdapter(async item => {
      if (item.role === 'planner') return { output: { schemaVersion: 2, id: 'x', goal: 'g', baseCommit: base, decisions: [], tasks: [task('T1'), task('T2')] } };
      if (item.role === 'reviewer') return { output: { schemaVersion: 1, taskId: 'demo', findings: [] } };
      await mkdir(path.join(item.cwd, 'src'), { recursive: true });
      await writeFile(path.join(item.cwd, 'src', `${item.taskId}.txt`), 'x\n');
      return report(item.taskId);
    }) };
    await runCli(['plan', 'g', '--provider', 'claude', '--id', 'demo'], root, deps);
    await runCli(['approve', 'demo'], root);
    return { root, deps };
  }

  it('counts planning, every task and the review', async () => {
    const { root, deps } = await planned(12);
    await runCli(['build', 'demo', '--provider', 'codex'], root, deps);
    await runCli(['verify', 'demo', '--review', '--provider', 'claude'], root, deps);
    expect(await runCli(['usage', 'demo'], root)).toMatchObject({
      calls: 4, coverage: 'partial', phases: { plan: 1, task: 2, review: 1 }, outcomes: { ok: 4 },
    });
    expect(await git(root, ['status', '--porcelain'])).toBe('');
  });

  it('stops a sequential build at the limit, keeping the verified commit', async () => {
    const { root, deps } = await planned(2);
    const result = await runCli(['build', 'demo', '--provider', 'codex'], root, deps);
    expect(result).toMatchObject({
      status: 'blocked', stop: { reason: 'limit', taskId: null }, tasks: [{ status: 'verified' }, { status: 'pending' }],
    });
    expect(await runCli(['usage', 'demo'], root)).toMatchObject({ calls: 2, maxAgentCalls: 2 });
  });

  it('refuses a review above the limit before changing state', async () => {
    const { root, deps } = await planned(3);
    await runCli(['build', 'demo', '--provider', 'codex'], root, deps);
    await expect(runCli(['verify', 'demo', '--review', '--provider', 'claude'], root, deps)).rejects.toThrow('call limit');
    expect(await runCli(['status', 'demo'], root)).toHaveProperty('status', 'built');
  });

  it('rejects unknown plans and extra arguments', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await expect(runCli(['usage', 'nope'], root)).rejects.toThrow('Unknown plan');
    await expect(runCli(['usage'], root)).rejects.toThrow('Usage: flow usage');
  });
});
