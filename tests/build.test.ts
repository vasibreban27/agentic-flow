import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentExecutionResult, AgentRequest, ProviderAdapter } from '../src/core/contracts/adapter.js';
import { configSchema, planSchema, unknownUsage } from '../src/core/contracts/schemas.js';
import type { Check, Config, Plan, State } from '../src/core/contracts/schemas.js';
import { approve, draftState, hash } from '../src/core/state/approval.js';
import { runBuild } from '../src/core/workflow/build.js';
import type { BuildPorts } from '../src/core/workflow/build.js';
import { reconcile } from '../src/core/workflow/transitions.js';
import { runCheck } from '../src/infrastructure/checks/run-check.js';
import { readJournal, saveState } from '../src/infrastructure/filesystem/journal.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import * as repository from '../src/infrastructure/git/repository.js';
import { defaultConfig, fixtureRepo, git, samplePlan, tempRoot, testNow } from './helpers.js';

type Report = Record<string, unknown>;
type Work = (request: AgentRequest, call: number) => Promise<Partial<Report> | void>;

const exitCheck = (code: number): Check => ({
  executable: process.execPath, args: ['-e', `process.exit(${code})`], cwd: '.', timeoutSeconds: 30,
  evidence: { type: 'exit-code' },
});

function report(taskId: string, over: Partial<Report> = {}): Report {
  return {
    schemaVersion: 1, taskId, outcome: 'done', summary: 'done', filesClaimed: [], evidence: [], concerns: [],
    stopReason: null, blockerCode: null, ...over,
  };
}
// An inline adapter: performs the scripted work, then returns a task report.
function worker(work: Work, requests: AgentRequest[] = []): ProviderAdapter {
  let call = 0;
  return {
    id: 'inline',
    async probe() {
      return {
        structuredOutput: true, usageReporting: false, nativeHooks: false,
        readOnlyMode: true, workspaceSandbox: true, mcpConfiguration: false,
      };
    },
    async execute(request): Promise<AgentExecutionResult> {
      requests.push(request);
      call += 1;
      const over = await work(request, call);
      return { status: 'ok', output: report(request.taskId, over ?? {}), usage: { ...unknownUsage }, durationMs: 0 };
    },
  };
}
const put = async (root: string, file: string, content = 'content\n') => {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), content);
};

interface Setup { plan?: Plan; config?: Partial<Config> }
async function harness(setup: Setup = {}) {
  const root = await fixtureRepo();
  const store = new JsonStore(root);
  await mkdir(path.join(root, '.flow'));
  await store.initializeIgnore();
  const config: Config = configSchema.parse({
    ...defaultConfig(), checks: { ...defaultConfig().checks, pass: exitCheck(0), fail: exitCheck(1),
      missing: { ...exitCheck(0), executable: 'definitely-not-an-executable-xyz' } },
    ...setup.config,
  });
  const base = await repository.head(root);
  const first = samplePlan().tasks[0]!;
  const plan: Plan = setup.plan ?? planSchema.parse({
    ...samplePlan(), id: 'demo', baseCommit: base,
    tasks: [
      { ...first, id: 'T1', title: 'First task', owns: ['src/one.ts'], checks: ['pass', 'human-review'] },
      { ...first, id: 'T2', title: 'Second task', owns: ['src/two.ts'], dependsOn: ['T1'], checks: ['pass'] },
    ],
  });
  const planned: Plan = { ...plan, baseCommit: base };
  await store.write('config.json', config);
  await store.write(`plans/${planned.id}.json`, planned);
  await saveState(store, planned.id, draftState(planned, config, testNow));
  const state = approve(draftState(planned, config, testNow), planned, config, base, testNow);
  await saveState(store, planned.id, state);
  const ports = (adapter: ProviderAdapter, over: Partial<BuildPorts> = {}): BuildPorts => ({
    git: {
      head: () => repository.head(root), branch: () => repository.branch(root),
      changes: () => repository.changes(root), commit: (paths, message) => repository.commit(root, paths, message),
    },
    adapter, root,
    runCheck: async (checkId, check, taskId, commit) => (await runCheck({
      root, checkId, check, taskId, commit, now: () => testNow,
    })).record,
    bindings: async () => ({
      planHash: hash(planSchema.parse(await store.read(`plans/${planned.id}.json`))),
      configHash: hash(configSchema.parse(await store.read('config.json'))),
    }),
    isConfined: file => repository.isCommittable(root, file),
    compose: async (task, current) => `COMPOSED ${task.id} at seq ${current.seq}`,
    save: next => saveState(store, planned.id, next), now: () => testNow, signal: new AbortController().signal,
    ...over,
  });
  const snapshot = async () => ({
    state: await readFile(path.join(root, '.flow', 'state', `${planned.id}.json`), 'utf8'),
    journal: await readJournal(store, planned.id),
  });
  const stored = async () => await store.read(`state/${planned.id}.json`) as State;
  return { root, store, config, plan: planned, state, base, ports, snapshot, stored };
}
type Harness = Awaited<ReturnType<typeof harness>>;
const run = (h: Harness, adapter: ProviderAdapter, over: Partial<BuildPorts> = {}, config = h.config) =>
  runBuild(h.state, h.plan, config, h.ports(adapter, over));
const cached = (root: string) => git(root, ['diff', '--cached', '--name-only']);

describe('runBuild with real Git', { timeout: 180_000 }, () => {
  it('builds two dependent tasks into two Flow commits with trailers', async () => {
    const h = await harness();
    const requests: AgentRequest[] = [];
    const final = await run(h, worker(async request => {
      await put(h.root, request.taskId === 'T1' ? 'src/one.ts' : 'src/two.ts');
      return { filesClaimed: ['ignored by the engine'] };
    }, requests));
    expect(final.status).toBe('built');
    expect(final.stop).toBeNull();
    expect(final.tasks.map(task => [task.id, task.status, task.attempts])).toEqual([['T1', 'verified', 1], ['T2', 'verified', 1]]);
    expect(requests.map(request => request.taskId)).toEqual(['T1', 'T2']);
    expect(requests[0]).toMatchObject({
      runId: 'demo', role: 'developer', tier: 'balanced', cwd: h.root, access: 'workspace-write',
      timeoutMs: 15 * 60_000, allowedMcpServers: [],
    });
    // The prompt comes from the compose port, with the state current at dispatch time.
    expect(requests.map(request => request.prompt)).toEqual(['COMPOSED T1 at seq 3', 'COMPOSED T2 at seq 6']);

    const log = (await git(h.root, ['log', '--format=%H', `${h.base}..HEAD`])).split('\n').reverse();
    expect(log).toHaveLength(2);
    expect(final.tasks.map(task => task.commit)).toEqual(log);
    expect(final.expectedHead).toBe(log[1]);
    expect(await git(h.root, ['rev-parse', `${log[0]}^`])).toBe(h.base);
    expect(await git(h.root, ['rev-parse', `${log[1]}^`])).toBe(log[0]);
    expect(await git(h.root, ['show', '--name-only', '--format=', log[0]!])).toBe('src/one.ts');
    expect(await git(h.root, ['show', '--name-only', '--format=', log[1]!])).toBe('src/two.ts');
    expect(await git(h.root, ['show', '-s', '--format=%B', log[0]!])).toBe(
      'flow(demo/T1): First task\n\nFlow-Plan: demo\nFlow-Task: T1');
    expect(await git(h.root, ['status', '--porcelain'])).toBe('');
    // Manual checks are skipped; each process check leaves evidence.
    expect(final.evidence.map(record => [record.checkId, record.taskId, record.outcome, record.commit])).toEqual([
      ['pass', 'T1', 'pass', h.base], ['pass', 'T2', 'pass', log[0]],
    ]);
    expect(await h.stored()).toEqual(final);
    expect((await readJournal(h.store, 'demo')).map(item => item.event)).toEqual([
      'draft', 'approve', 'start-run', 'start-task', 'task-built', 'task-verified',
      'start-task', 'task-built', 'task-verified', 'finish-build',
    ]);
  });

  describe('preconditions leave state and journal untouched', () => {
    const refused = async (h: Harness, expected: string | RegExp, over: Partial<BuildPorts> = {}) => {
      const before = await h.snapshot();
      let called = 0;
      const adapter = worker(async () => { called += 1; });
      await expect(run(h, adapter, over)).rejects.toThrow(expected);
      expect(called).toBe(0);
      expect(await h.snapshot()).toEqual(before);
    };
    it('refuses a plan that is not approved', async () => {
      const h = await harness();
      const draft = draftState(h.plan, h.config, testNow);
      await expect(runBuild(draft, h.plan, h.config, h.ports(worker(async () => undefined)))).rejects.toThrow('approved');
      await expect(runBuild({ ...h.state, status: 'blocked' }, h.plan, h.config, h.ports(worker(async () => undefined))))
        .rejects.toThrow('flow resume');
    });
    it('refuses unsupported task kinds', async () => {
      const first = samplePlan().tasks[0]!;
      const h = await harness({ plan: { ...samplePlan(), id: 'demo', tasks: [
        { ...first, id: 'T1', kind: 'spike', role: 'planner', owns: ['notes.md'], checks: ['human-review'] },
      ] } });
      await refused(h, 'spike');
    });
    it('refuses a protected branch and a detached HEAD', async () => {
      const h = await harness();
      await git(h.root, ['checkout', '-b', 'main']);
      await refused(h, 'protected branch');
      await git(h.root, ['checkout', '--detach']);
      await refused(h, 'detached');
    });
    it('refuses a dirty tree', async () => {
      const h = await harness();
      await put(h.root, 'stray.txt');
      await refused(h, 'clean working tree');
    });
    it('refuses a HEAD that is not the plan base', async () => {
      const h = await harness();
      await git(h.root, ['commit', '--allow-empty', '-m', 'moved']);
      await refused(h, 'base commit');
    });
  });

  describe('blocks without committing', () => {
    const blocked = async (h: Harness, final: State, reason: string, detail: string | RegExp) => {
      expect(final.status).toBe('blocked');
      expect(final.stop).toMatchObject({ reason, taskId: 'T1' });
      expect(final.stop?.detail).toMatch(detail);
      expect(final.tasks[0]).toMatchObject({ status: 'blocked', commit: null });
      expect(await repository.head(h.root)).toBe(h.base);
      expect(await h.stored()).toEqual(final);
    };
    it('on an adapter failure', async () => {
      const h = await harness();
      const adapter: ProviderAdapter = {
        ...worker(async () => undefined),
        execute: async () => ({ status: 'failed', output: null, usage: { ...unknownUsage }, durationMs: 0, errorCode: 'RATE_LIMIT' }),
      };
      await blocked(h, await run(h, adapter), 'blocked', 'RATE_LIMIT');
    });
    it('on a report for another task', async () => {
      const h = await harness();
      const adapter: ProviderAdapter = {
        ...worker(async () => undefined),
        execute: async () => ({ status: 'ok', output: report('T2'), usage: { ...unknownUsage }, durationMs: 0 }),
      };
      await blocked(h, await run(h, adapter), 'blocked', 'T2');
    });
    it('on failed and blocked reports, using the reported stop reason', async () => {
      const h = await harness();
      await blocked(h, await run(h, worker(async () => ({ outcome: 'failed', summary: 'could not' }))), 'blocked', 'could not');
      const g = await harness();
      await blocked(g, await run(g, worker(async () => ({
        outcome: 'blocked', stopReason: 'decision', summary: 'needs a person',
      }))), 'decision', 'needs a person');
    });
    it('when the task produced no changes', async () => {
      const h = await harness();
      await blocked(h, await run(h, worker(async () => undefined)), 'blocked', 'no changes');
    });
    it('records evidence for a failing check and commits nothing', async () => {
      const first = samplePlan().tasks[0]!;
      const h = await harness({ plan: { ...samplePlan(), id: 'demo', tasks: [
        { ...first, id: 'T1', owns: ['src/one.ts'], checks: ['pass', 'fail'] },
      ] } });
      const final = await run(h, worker(async () => { await put(h.root, 'src/one.ts'); }));
      await blocked(h, final, 'blocked', 'fail');
      expect(final.evidence.map(record => [record.checkId, record.outcome])).toEqual([['pass', 'pass'], ['fail', 'fail']]);
      expect(final.tasks[0]?.status).toBe('blocked');
      expect(await readFile(path.join(h.root, 'src/one.ts'), 'utf8')).toBe('content\n');
    });
    it('blocks with scope when a passing check writes outside the task, and commits nothing', async () => {
      const first = samplePlan().tasks[0]!;
      const h = await harness({
        config: { checks: { ...defaultConfig().checks, writes: {
          executable: process.execPath, args: ['-e', `require('fs').writeFileSync('metric.json', '{}')`],
          cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' },
        } } },
        plan: { ...samplePlan(), id: 'demo', tasks: [{ ...first, id: 'T1', owns: ['src/one.ts'], checks: ['writes'] }] },
      });
      const final = await run(h, worker(async () => { await put(h.root, 'src/one.ts'); }));
      expect(final.status).toBe('blocked');
      expect(final.stop).toMatchObject({ reason: 'scope', taskId: 'T1' });
      expect(final.stop?.detail).toContain('metric.json was changed by a check');
      expect(final.evidence).toMatchObject([{ checkId: 'writes', outcome: 'pass' }]);
      expect(await cached(h.root)).toBe('');
      expect(await repository.head(h.root)).toBe(h.base);
    });
    it('commits an owned file that a passing check rewrites', async () => {
      const first = samplePlan().tasks[0]!;
      const h = await harness({
        config: { checks: { ...defaultConfig().checks, format: {
          executable: process.execPath, args: ['-e', `require('fs').writeFileSync('src/one.ts', 'formatted\\n')`],
          cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' },
        } } },
        plan: { ...samplePlan(), id: 'demo', tasks: [{ ...first, id: 'T1', owns: ['src/one.ts'], checks: ['format'] }] },
      });
      const final = await run(h, worker(async () => { await put(h.root, 'src/one.ts'); }));
      expect(final.status).toBe('built');
      expect(await git(h.root, ['show', 'HEAD:src/one.ts'])).toBe('formatted');
      expect(await git(h.root, ['status', '--porcelain'])).toBe('');
    });
    it('records evidence for an erroring check', async () => {
      const first = samplePlan().tasks[0]!;
      const h = await harness({ plan: { ...samplePlan(), id: 'demo', tasks: [
        { ...first, id: 'T1', owns: ['src/one.ts'], checks: ['missing'] },
      ] } });
      const final = await run(h, worker(async () => { await put(h.root, 'src/one.ts'); }));
      await blocked(h, final, 'blocked', 'missing error');
      expect(final.evidence).toMatchObject([{ checkId: 'missing', outcome: 'error', taskId: 'T1' }]);
    });
    it('when a commit hook rejects the commit', async () => {
      const h = await harness();
      const hooks = path.join(await tempRoot(), 'hooks');
      await mkdir(hooks);
      await writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho hook-says-no >&2\nexit 1\n', { mode: 0o755 });
      await git(h.root, ['config', 'core.hooksPath', hooks.replaceAll('\\', '/')]);
      const final = await run(h, worker(async () => { await put(h.root, 'src/one.ts'); }));
      await blocked(h, final, 'blocked', 'Commit failed');
      expect(final.stop?.detail).toContain('hook-says-no');
      expect(final.tasks[0]?.status).toBe('blocked');
      expect(await git(h.root, ['status', '--porcelain'])).not.toBe('');
    });
    it('with a limit stop when the call budget is spent, before any call', async () => {
      const h = await harness();
      let called = 0;
      const final = await run(h, worker(async () => { called += 1; }), { spentCalls: async () => h.config.execution.maxAgentCalls });
      expect(final).toMatchObject({ status: 'blocked', stop: { reason: 'limit', taskId: null }, tasks: [{ status: 'pending' }, { status: 'pending' }] });
      expect(final.stop?.detail).toContain('Agent call limit');
      expect(called).toBe(0);
    });
    it('between tasks when the run window ends, and resumes with a new window', async () => {
      const h = await harness();
      let clock = 0;
      const requests: AgentRequest[] = [];
      const work = worker(async request => {
        await put(h.root, request.taskId === 'T1' ? 'src/one.ts' : 'src/two.ts');
        clock += 40 * 60_000;
      }, requests);
      const config = configSchema.parse({ ...h.config, execution: { ...h.config.execution, maxRunMinutes: 40 } });
      const final = await run(h, work, { monotonicMs: () => clock, bindings: async () => ({ planHash: h.state.planHash, configHash: h.state.configHash }) }, config);
      expect(final).toMatchObject({ status: 'blocked', stop: { reason: 'blocked', taskId: null }, tasks: [{ status: 'verified' }, { status: 'pending' }] });
      expect(final.stop?.detail).toContain('Run time limit');
      const resumed = await runBuild(final, h.plan, config, h.ports(work, { monotonicMs: () => clock }), true);
      expect(resumed.status).toBe('built');
    });
    it('caps a provider call at the time left in the run window', async () => {
      const h = await harness();
      const requests: AgentRequest[] = [];
      const config = configSchema.parse({ ...h.config, execution: { ...h.config.execution, maxRunMinutes: 2 } });
      await run(h, worker(async () => {}, requests), { monotonicMs: () => 0 }, config);
      expect(requests[0]?.timeoutMs).toBe(2 * 60_000);
    });
    it('with a limit stop when attempts are exhausted', async () => {
      const h = await harness();
      const strict = { ...h.config, execution: { ...h.config.execution, maxAttemptsPerTask: 0 } } as Config;
      let called = 0;
      const final = await run(h, worker(async () => { called += 1; }), {}, strict);
      expect(final.stop).toMatchObject({ reason: 'limit', taskId: 'T1' });
      expect(called).toBe(0);
    });
  });

  describe('scope violations block with reason scope and revert nothing', () => {
    const scoped = async (h: Harness, work: Work, detail: string | RegExp) => {
      const final = await run(h, worker(work));
      expect(final.status).toBe('blocked');
      expect(final.stop).toMatchObject({ reason: 'scope', taskId: 'T1' });
      expect(final.stop?.detail).toMatch(detail);
      expect(final.tasks[0]).toMatchObject({ status: 'blocked', commit: null });
      expect(final.evidence).toEqual([]);
      expect((await readJournal(h.store, 'demo')).at(-1)?.event).toBe('block');
      return final;
    };
    it('for a new out-of-scope file', async () => {
      const h = await harness();
      await scoped(h, async () => { await put(h.root, 'src/one.ts'); await put(h.root, 'src/other.ts'); }, 'src/other.ts');
      expect(await cached(h.root)).toBe('');
      expect(await readFile(path.join(h.root, 'src/other.ts'), 'utf8')).toBe('content\n');
      expect(await repository.head(h.root)).toBe(h.base);
    });
    it('for an out-of-scope deletion', async () => {
      const h = await harness();
      await scoped(h, async () => { await put(h.root, 'src/one.ts'); await rm(path.join(h.root, 'README.md')); }, 'README.md');
      expect(await cached(h.root)).toBe('');
    });
    it('for a protected path inside an owned directory', async () => {
      const first = samplePlan().tasks[0]!;
      const h = await harness({ plan: { ...samplePlan(), id: 'demo', tasks: [
        { ...first, id: 'T1', owns: ['docs'], checks: ['pass'] },
      ] } });
      await scoped(h, async () => { await put(h.root, 'docs/a.md'); await put(h.root, 'docs/.env.local'); }, /docs\/\.env\.local is a protected path/);
      expect(await cached(h.root)).toBe('');
    });
    it('for a file in the configured Git hooks directory', async () => {
      const first = samplePlan().tasks[0]!;
      const h = await harness({ plan: planSchema.parse({ ...samplePlan(), tasks: [{ ...first, owns: ['src'], checks: ['pass'] }] }) });
      await git(h.root, ['config', 'core.hooksPath', 'src/hooks']);
      await scoped(h, async () => { await put(h.root, 'src/hooks/pre-commit', '#!/bin/sh\n'); }, 'Git hook');
    });
    it('for a prefix that is not an owned directory', async () => {
      const h = await harness();
      await scoped(h, async () => { await put(h.root, 'src/one.ts'); await put(h.root, 'src/one.ts.bak'); }, 'src/one.ts.bak');
    });
    it('for an out-of-scope file the worker staged', async () => {
      const h = await harness();
      await scoped(h, async () => {
        await put(h.root, 'src/one.ts');
        await put(h.root, 'other.txt');
        await git(h.root, ['add', 'other.txt']);
      }, 'other.txt');
      // Flow itself stages nothing: only the worker's own staging remains.
      expect(await cached(h.root)).toBe('other.txt');
    });
    it('for a worker commit', async () => {
      const h = await harness();
      await scoped(h, async () => {
        await put(h.root, 'src/one.ts');
        await git(h.root, ['add', 'src/one.ts']);
        await git(h.root, ['commit', '-m', 'worker commit']);
      }, 'HEAD moved');
    });
    it('for a branch switch', async () => {
      const h = await harness();
      await scoped(h, async () => { await put(h.root, 'src/one.ts'); await git(h.root, ['checkout', '-b', 'elsewhere']); }, 'branch');
      expect(await repository.head(h.root)).toBe(h.base);
    });
    it('when the Flow plan changed during the task', async () => {
      const h = await harness();
      await scoped(h, async () => {
        await put(h.root, 'src/one.ts');
        await h.store.write('plans/demo.json', { ...h.plan, goal: 'rewritten by the worker' });
      }, 'plan or configuration');
    });
    it('when the Flow config changed during the task', async () => {
      const h = await harness();
      await scoped(h, async () => {
        await put(h.root, 'src/one.ts');
        await h.store.write('config.json', { ...h.config, defaultProvider: 'other' });
      }, 'plan or configuration');
    });
    it('for a symlinked path under an owned directory', async () => {
      const first = samplePlan().tasks[0]!;
      const h = await harness({ plan: { ...samplePlan(), id: 'demo', tasks: [
        { ...first, id: 'T1', owns: ['src'], checks: ['pass'] },
      ] } });
      const outside = await tempRoot();
      await writeFile(path.join(outside, 'secret.txt'), 'outside\n');
      // A directory symlink works on POSIX; a junction is the Windows equivalent.
      await scoped(h, async () => {
        await put(h.root, 'src/ok.ts');
        await symlink(outside, path.join(h.root, 'src', 'link'), process.platform === 'win32' ? 'junction' : 'dir');
      }, /src\/link/);
      expect(await cached(h.root)).toBe('');
    });
  });

  it('can be reconciled when the process stops between the commit and the save', async () => {
    const h = await harness();
    const adapter = worker(async () => { await put(h.root, 'src/one.ts'); });
    await expect(run(h, adapter, { save: async next => {
      if (next.tasks.some(task => task.status === 'verified')) throw new Error('simulated crash');
      await saveState(h.store, 'demo', next);
    } })).rejects.toThrow('simulated crash');
    const stale = await h.stored();
    expect(stale.tasks[0]?.status).toBe('built');
    expect(stale.expectedHead).toBe(h.base);
    const observed = await repository.observe(h.root);
    expect(observed).toMatchObject({ parent: h.base, trailer: { planId: 'demo', taskId: 'T1' } });
    const healed = reconcile(stale, h.plan, observed, testNow);
    expect(healed.tasks[0]).toMatchObject({ status: 'verified', commit: observed.head });
    expect(healed.expectedHead).toBe(observed.head);
    await saveState(h.store, 'demo', healed);
    expect((await readJournal(h.store, 'demo')).at(-1)?.event).toBe('reconcile');
  });
});
