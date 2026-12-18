import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import { configSchema, planSchema } from '../src/core/contracts/schemas.js';
import type { Check, Config, Plan, State } from '../src/core/contracts/schemas.js';
import { confinedPath } from '../src/core/policy/paths.js';
import { approve, draftState, hash } from '../src/core/state/approval.js';
import { attest } from '../src/core/state/evidence.js';
import { runBuild } from '../src/core/workflow/build.js';
import { runVerify, reviewDiffLimit } from '../src/core/workflow/verify.js';
import type { VerifyPorts, VerifyResult } from '../src/core/workflow/verify.js';
import { runCheck } from '../src/infrastructure/checks/run-check.js';
import { readJournal, saveState } from '../src/infrastructure/filesystem/journal.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import * as repository from '../src/infrastructure/git/repository.js';
import { defaultConfig, fixtureRepo, samplePlan, scriptedAdapter, testNow } from './helpers.js';
import type { Reply } from './helpers.js';

const exitCheck = (code: number): Check => ({
  executable: process.execPath, args: ['-e', `process.exit(${code})`], cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' },
});
const writerCheck: Check = {
  executable: process.execPath, args: ['-e', "require('fs').writeFileSync('verify-output.txt', 'x')"], cwd: '.',
  timeoutSeconds: 30, evidence: { type: 'exit-code' },
};
const missingCheck: Check = { ...exitCheck(0), executable: 'definitely-not-an-executable-xyz' };

const put = async (root: string, file: string, content = 'content\n') => {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), content);
};
const review = (plan: string, findings: { severity: string; file?: string; reason?: string }[] = []) => ({
  output: {
    schemaVersion: 1, taskId: plan,
    findings: findings.map(item => ({ file: 'src/one.ts', reason: 'a reason', evidence: 'some evidence', ...item })),
  },
});

interface Setup { risk?: 'normal' | 'sensitive'; bigFile?: boolean }
// Builds a real plan with two Flow commits (inline worker adapter), leaving a `built` state.
async function harness(setup: Setup = {}) {
  const root = await fixtureRepo();
  const store = new JsonStore(root);
  await mkdir(path.join(root, '.flow'));
  await store.initializeIgnore();
  const config: Config = configSchema.parse({
    ...defaultConfig(), checks: { ...defaultConfig().checks, pass: exitCheck(0) },
  });
  const base = await repository.head(root);
  const first = samplePlan().tasks[0]!;
  const plan: Plan = planSchema.parse({
    ...samplePlan(), id: 'demo', baseCommit: base,
    tasks: [
      { ...first, id: 'T1', title: 'First task', owns: ['src/one.ts'], checks: ['pass', 'human-review'], risk: setup.risk ?? 'normal' },
      { ...first, id: 'T2', title: 'Second task', owns: ['src/two.ts'], dependsOn: ['T1'], checks: ['pass'] },
    ],
  });
  await store.write('config.json', config);
  await store.write('plans/demo.json', plan);
  await saveState(store, 'demo', draftState(plan, config, testNow));
  const approved = approve(draftState(plan, config, testNow), plan, config, base, testNow);
  await saveState(store, 'demo', approved);
  const runCheckAt = (checkId: string, check: Check, taskId: string | null, commit: string) =>
    runCheck({ root, checkId, check, taskId, commit, now: () => testNow }).then(result => result.record);
  const built = await runBuild(approved, plan, config, {
    git: {
      head: () => repository.head(root), branch: () => repository.branch(root), changes: () => repository.changes(root),
      commit: (paths, message) => repository.commit(root, paths, message),
    },
    adapter: scriptedAdapter(async request => {
      await put(root, request.taskId === 'T1' ? 'src/one.ts' : 'src/two.ts', setup.bigFile ? `${'a line of code\n'.repeat(30000)}` : 'content\n');
      return { output: {
        schemaVersion: 1, taskId: request.taskId, outcome: 'done', summary: 'done', filesClaimed: [], evidence: [],
        concerns: [], stopReason: null, blockerCode: null,
      } };
    }),
    root, runCheck: runCheckAt,
    bindings: async () => ({ planHash: hash(plan), configHash: hash(config) }),
    isConfined: async file => { try { await confinedPath(root, file); return true; } catch { return false; } },
    compose: async task => `COMPOSED ${task.id}`, save: next => saveState(store, 'demo', next),
    now: () => testNow, signal: new AbortController().signal,
  });
  if (built.status !== 'built') throw new Error(`Fixture build ended ${built.status}`);
  const head = await repository.head(root);
  const attested = (state: State, taskId: string | null = 'T1') =>
    attest(state, plan, config, 'human-review', taskId, head, testNow);
  const ports = (over: Partial<VerifyPorts> = {}): VerifyPorts => ({
    git: {
      head: () => repository.head(root), changes: () => repository.changes(root),
      diff: (from, to, max) => repository.diff(root, from, to, max),
    },
    root, runCheck: runCheckAt,
    composeReview: async (_state, diff, truncated) => `REVIEW truncated=${truncated}\n${diff}`,
    saveReport: async entry => { await store.write('reports/demo-review.json', entry); return '.flow/reports/demo-review.json'; },
    save: next => saveState(store, 'demo', next), now: () => testNow, signal: new AbortController().signal, ...over,
  });
  const snapshot = async () => ({
    state: await readFile(path.join(root, '.flow', 'state', 'demo.json'), 'utf8'),
    journal: await readJournal(store, 'demo'),
  });
  const verify = (state: State, over: Partial<VerifyPorts> = {}, withConfig = config): Promise<VerifyResult> =>
    runVerify(state, plan, withConfig, ports(over));
  const swap = (checks: Record<string, Check>): Config => ({ ...config, checks: { ...config.checks, ...checks } });
  return { root, store, config, plan, built, head, base, attested, ports, snapshot, verify, swap };
}
type Harness = Awaited<ReturnType<typeof harness>>;
const ready = (h: Harness) => h.attested(h.built);
const reviewer = (reply: Reply | ((request: AgentRequest) => Reply | Promise<Reply>), requests: AgentRequest[] = []) =>
  scriptedAdapter(request => typeof reply === 'function' ? reply(request) : reply, requests);

describe('runVerify with real Git', { timeout: 240_000 }, () => {
  it('completes a built plan: manual and process evidence at HEAD, each check once', async () => {
    const h = await harness();
    const result = await h.verify(ready(h));
    expect(result.state.status).toBe('complete');
    expect(result.review).toBeUndefined();
    const added = result.state.evidence.slice(h.built.evidence.length);
    expect(added).toEqual([
      { checkId: 'human-review', taskId: 'T1', type: 'manual', outcome: 'pass', exitCode: null, metricValue: null, commit: h.head, recordedAt: testNow },
      expect.objectContaining({ checkId: 'pass', taskId: null, type: 'exit-code', outcome: 'pass', exitCode: 0, commit: h.head }),
    ]);
    expect((await readJournal(h.store, 'demo')).slice(-3).map(item => item.event)).toEqual(['start-verify', 'verify-passed', 'complete']);
    expect(await h.store.read('state/demo.json')).toEqual(result.state);
    expect(await repository.head(h.root)).toBe(h.head);
    expect(await repository.changes(h.root)).toEqual([]);
  });

  it('accepts a plan-wide attestation and records manual evidence per task', async () => {
    const h = await harness();
    const result = await h.verify(h.attested(h.built, null));
    expect(result.state.status).toBe('complete');
    expect(result.state.evidence.filter(record => record.type === 'manual')).toMatchObject([{ taskId: 'T1', checkId: 'human-review' }]);
  });

  it('refuses without changing anything when a precondition fails', async () => {
    const h = await harness();
    const refuse = async (state: State, message: string | RegExp, over: Partial<VerifyPorts> = {}) => {
      const before = await h.snapshot();
      await expect(h.verify(state, over), String(message)).rejects.toThrow(message);
      expect(await h.snapshot()).toEqual(before);
    };
    await refuse(h.built, 'Missing manual attestations at HEAD: human-review/T1');
    await expect(h.verify(h.built)).rejects.toThrow('flow attest');
    await refuse({ ...ready(h), status: 'approved' }, 'only from a built plan');
    await refuse(ready(h), 'does not match the commit Flow expects', { git: { ...h.ports().git, head: async () => 'c'.repeat(40) } });
    await put(h.root, 'src/dirty.ts');
    await refuse(ready(h), 'clean working tree');
  });

  it('does not accept an attestation recorded at another commit', async () => {
    const h = await harness();
    const stale = attest(h.built, h.plan, h.config, 'human-review', 'T1', 'd'.repeat(40), testNow);
    await expect(h.verify(stale)).rejects.toThrow('human-review/T1');
  });

  it('refuses a sensitive plan without a review and leaves state untouched', async () => {
    const h = await harness({ risk: 'sensitive' });
    const before = await h.snapshot();
    await expect(h.verify(ready(h))).rejects.toThrow('--review');
    expect(await h.snapshot()).toEqual(before);
    const passing = await h.verify(ready(h), { adapter: reviewer(review('demo')) });
    expect(passing.state.status).toBe('complete');
  });

  it.each([['fails', exitCheck(1), 'fail'], ['errors', missingCheck, 'error']] as const)(
    'blocks when a final check %s',
    async (_name, check, outcome) => {
      const h = await harness();
      const result = await h.verify(ready(h), {}, h.swap({ pass: check }));
      expect(result.state.status).toBe('blocked');
      expect(result.state.stop).toEqual({ reason: 'blocked', taskId: null, detail: `Final check pass ${outcome}` });
      expect(result.state.evidence.at(-1)).toMatchObject({ checkId: 'pass', taskId: null, outcome, commit: h.head });
      expect(await h.store.read('state/demo.json')).toEqual(result.state);
      expect(result.state.tasks.every(task => task.status === 'verified')).toBe(true);
    });

  it('blocks with a scope stop when a check changes the working tree', async () => {
    const h = await harness();
    const result = await h.verify(ready(h), {}, h.swap({ pass: writerCheck }));
    expect(result.state.status).toBe('blocked');
    expect(result.state.stop).toMatchObject({ reason: 'scope', taskId: null });
    expect(result.state.stop?.detail).toContain('verify changed the working tree');
    expect(result.state.stop?.detail).toContain('verify-output.txt');
  });

  it('reviews the diff read-only, stores the report and treats low findings as follow-ups', async () => {
    const h = await harness();
    const requests: AgentRequest[] = [];
    const result = await h.verify(ready(h), {
      adapter: reviewer({ ...review('demo', [{ severity: 'low' }, { severity: 'medium' }, { severity: 'low' }]), usage: {
        inputTokens: 5, outputTokens: 6, cachedInputTokens: null, reasoningTokens: null, estimatedCostUsd: null,
      } }, requests),
    });
    expect(result.state.status).toBe('complete');
    expect(result.review).toEqual({ findings: { low: 2, medium: 1, high: 0, critical: 0 }, report: '.flow/reports/demo-review.json' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      runId: 'demo', taskId: 'review', role: 'reviewer', tier: 'balanced', access: 'read-only', allowedMcpServers: [],
    });
    expect(requests[0]?.outputSchema).toHaveProperty('properties.findings');
    expect(requests[0]?.prompt).toContain('REVIEW truncated=false');
    expect(requests[0]?.prompt).toContain('+++ b/src/one.ts');
    expect(requests[0]?.prompt).toContain('+++ b/src/two.ts');
    const stored = await h.store.read('reports/demo-review.json') as { report: { findings: unknown[] }; usage: { inputTokens: number } };
    expect(stored.report.findings).toHaveLength(3);
    expect(stored.usage.inputTokens).toBe(5);
  });

  it.each(['high', 'critical'] as const)('blocks on a %s finding with a decision stop and keeps the report', async severity => {
    const h = await harness();
    const result = await h.verify(ready(h), {
      adapter: reviewer(review('demo', [{ severity: 'low' }, { severity, file: 'src/two.ts', reason: 'unsafe input' }])),
    });
    expect(result.state.status).toBe('blocked');
    expect(result.state.stop).toMatchObject({ reason: 'decision', taskId: null });
    expect(result.state.stop?.detail).toContain(`${severity} src/two.ts: unsafe input`);
    expect(result.state.stop?.detail).not.toContain('low ');
    expect(result.review?.findings[severity]).toBe(1);
    expect(await h.store.exists('reports/demo-review.json')).toBe(true);
  });

  it('blocks on a failed reviewer, an invalid answer and a report for another id, storing no report', async () => {
    for (const [reply, detail] of [
      [{ status: 'blocked', errorCode: 'TIMEOUT' }, 'Reviewer call blocked (TIMEOUT)'],
      [{ status: 'failed', errorCode: 'RATE_LIMIT' }, 'Reviewer call failed (RATE_LIMIT)'],
      [{ output: { findings: 'nope' } }, 'Reviewer call failed (INVALID_OUTPUT)'],
      [review('someone-else'), 'Review report is for someone-else, expected demo'],
    ] as [Reply, string][]) {
      const h = await harness();
      const result = await h.verify(ready(h), { adapter: reviewer(reply) });
      expect(result.state.status).toBe('blocked');
      expect(result.state.stop).toEqual({ reason: 'blocked', taskId: null, detail });
      expect(await h.store.exists('reports/demo-review.json')).toBe(false);
      expect(result.review).toBeUndefined();
    }
  });

  it('blocks when the reviewer changes the working tree', async () => {
    const h = await harness();
    const result = await h.verify(ready(h), {
      adapter: reviewer(async () => { await put(h.root, 'src/sneaky.ts'); return review('demo'); }),
    });
    expect(result.state.stop).toMatchObject({ reason: 'scope' });
    expect(result.state.stop?.detail).toContain('src/sneaky.ts');
  });

  it('flags a truncated diff and caps it at the limit', async () => {
    const h = await harness({ bigFile: true });
    const requests: AgentRequest[] = [];
    const seen: { size: number; truncated: boolean }[] = [];
    const result = await h.verify(ready(h), {
      adapter: reviewer(review('demo'), requests),
      composeReview: async (_state, diff, truncated) => { seen.push({ size: Buffer.byteLength(diff), truncated }); return `TRUNCATED=${truncated}`; },
    });
    expect(result.state.status).toBe('complete');
    expect(seen).toEqual([{ size: reviewDiffLimit, truncated: true }]);
    expect(requests[0]?.prompt).toBe('TRUNCATED=true');
  });
});
