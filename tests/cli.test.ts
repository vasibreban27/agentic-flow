import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import { exitCodeFor } from '../src/cli/exit-code.js';
import { doctor } from '../src/cli/doctor.js';
import { readJournal } from '../src/infrastructure/filesystem/journal.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import type { Check } from '../src/core/contracts/schemas.js';
import { defaultConfig, fixtureRepo, git, scriptedAdapter, tempRoot } from './helpers.js';
import type { Reply } from './helpers.js';

// Each test spawns many Git processes; on Windows a single test already takes ~13 s
// alone and exceeds 15 s under full-suite load.
describe('M1 CLI in disposable repositories', { timeout: 60_000 }, () => {
  it('initializes without changing project instructions or tracked files', async () => {
    const root = await fixtureRepo();
    await writeFile(path.join(root, 'AGENTS.md'), 'Project rules\n');
    await writeFile(path.join(root, '.gitignore'), 'existing\n');
    const before = await git(root, ['status', '--porcelain']);
    await expect(runCli(['init'], root)).resolves.toMatchObject({ initialized: true, checks: ['human-review'] });
    expect(await new JsonStore(root).read('config.json')).toEqual(defaultConfig());
    expect(await readFile(path.join(root, 'AGENTS.md'), 'utf8')).toBe('Project rules\n');
    expect(await readFile(path.join(root, '.gitignore'), 'utf8')).toBe('existing\n');
    expect(await git(root, ['status', '--porcelain'])).toBe(before);
    await expect(runCli(['init'], root)).rejects.toThrow('preserved');
  });
  it('round trips fake plan, explicit approval and provider-free status', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    const draft = await runCli(['plan', 'Demo contract', '--provider', 'fake', '--id', 'demo'], root);
    expect(draft).toMatchObject({ demonstration: true, state: { status: 'draft' }, usage: { inputTokens: null } });
    expect(await runCli(['status', 'demo'], root)).toHaveProperty('status', 'draft');
    expect((await readJournal(new JsonStore(root), 'demo')).map(item => [item.seq, item.event])).toEqual([[0, 'draft']]);
    expect(await runCli(['approve', 'demo'], root)).toHaveProperty('status', 'approved');
    expect(await runCli(['status', 'demo'], root)).toHaveProperty('status', 'approved');
    expect((await readJournal(new JsonStore(root), 'demo')).map(item => [item.seq, item.event])).toEqual([[0, 'draft'], [1, 'approve']]);
    await expect(runCli(['approve', 'demo'], root)).rejects.toThrow('Only a draft');
    await expect(runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root)).rejects.toThrow('already exists');
    expect(await git(root, ['status', '--porcelain'])).toBe('');
  });
  it('refuses tampered plans and changed configurations', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    const store = new JsonStore(root);
    const originalPlan = await store.read('plans/demo.json') as Record<string, unknown>;
    await store.write('plans/demo.json', { ...originalPlan, goal: 'tampered' });
    await expect(runCli(['approve', 'demo'], root)).rejects.toThrow('planHash');
    await store.write('plans/demo.json', originalPlan);
    await store.write('config.json', { ...defaultConfig(), defaultProvider: 'changed' });
    await expect(runCli(['approve', 'demo'], root)).rejects.toThrow('configHash');
  });
  it('invalidates approval if HEAD changes and fails closed on interrupted drafts', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    await runCli(['approve', 'demo'], root);
    await git(root, ['-c', 'user.name=Flow Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-m', 'HEAD changed']);
    await expect(runCli(['status', 'demo'], root)).rejects.toThrow('HEAD');
    const store = new JsonStore(root);
    await store.write('plans/interrupted.json', { ...await store.read('plans/demo.json') as object, id: 'interrupted' });
    await expect(runCli(['status', 'interrupted'], root)).rejects.toThrow();
    await expect(runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'interrupted'], root)).rejects.toThrow('already exists');
  });
  it('fails closed on version 1 config, plan and state records', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    const store = new JsonStore(root);
    const state = await store.read('state/demo.json') as object;
    await store.write('state/demo.json', { ...state, schemaVersion: 1 });
    await expect(runCli(['status', 'demo'], root)).rejects.toThrow('schema version 1');
    await store.write('state/demo.json', state);
    const plan = await store.read('plans/demo.json') as object;
    await store.write('plans/demo.json', { ...plan, schemaVersion: 1 });
    await expect(runCli(['status', 'demo'], root)).rejects.toThrow('schema version 1');
    await store.write('config.json', { ...defaultConfig(), schemaVersion: 1 });
    await expect(runCli(['status', 'demo'], root)).rejects.toThrow('schema version 1');
  });
  it('does not invoke real providers or accept malformed arguments', async () => {
    const root = await tempRoot();
    await expect(runCli(['plan', 'Demo', '--provider', 'codex'], root)).rejects.toThrow('Usage: flow plan');
    for (const args of [['build', 'demo'], ['init', '--force'], ['approve', '../escape'], ['doctor', '--fix'], ['status']]) {
      await expect(runCli(args, root)).rejects.toThrow();
    }
    expect(await runCli(['--help'], root)).toContain('flow attest');
  });
  it('rejects malformed build commands', async () => {
    const root = await tempRoot();
    for (const args of [['build'], ['build', 'demo'], ['build', 'demo', '--provider', 'fake', '--extra'], ['build', '../escape', '--provider', 'fake']]) {
      await expect(runCli(args, root), args.join(' ')).rejects.toThrow();
    }
    await expect(runCli(['build', 'demo'], root)).rejects.toThrow('Usage: flow build');
    expect(await runCli(['--help'], root)).toContain('flow build');
  });
  it('refuses to build a draft', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    const before = await readFile(path.join(root, '.flow/state/demo.json'), 'utf8');
    await expect(runCli(['build', 'demo', '--provider', 'fake'], root)).rejects.toThrow('approved');
    expect(await readFile(path.join(root, '.flow/state/demo.json'), 'utf8')).toBe(before);
  });
  it('blocks a fake-provider build on the first task because the fake refuses workspace-write', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    await runCli(['approve', 'demo'], root);
    const result = await runCli(['build', 'demo', '--provider', 'fake'], root) as {
      status: string; tasks: { id: string; status: string }[]; stop: { reason: string; detail: string };
    };
    expect(result.status).toBe('blocked');
    expect(result.tasks).toMatchObject([{ id: 'T1', status: 'blocked' }]);
    expect(result.stop.reason).toBe('blocked');
    expect(result.stop.detail).toContain('UNSUPPORTED_CAPABILITY');
    expect(exitCodeFor('build', result)).toBe(2);
    expect(await runCli(['status', 'demo'], root)).toHaveProperty('status', 'blocked');
    expect((await readJournal(new JsonStore(root), 'demo')).map(item => item.event)).toEqual([
      'draft', 'approve', 'start-run', 'start-task', 'block',
    ]);
    expect(await git(root, ['status', '--porcelain'])).toBe('');
  });
  it('discovers the project profile and caches it inside .flow only', async () => {
    const root = await fixtureRepo();
    await expect(runCli(['discover'], root)).rejects.toThrow('flow init');
    await runCli(['init'], root);
    await writeFile(path.join(root, 'package.json'), '{}\n');
    await writeFile(path.join(root, 'AGENTS.md'), 'Project rules\n');
    const profile = await runCli(['discover'], root) as { modules: unknown[]; instructions: string[]; key: string };
    expect(profile.modules).toEqual([{ path: '.', ecosystem: 'node', manifests: ['package.json'] }]);
    expect(profile.instructions).toEqual(['AGENTS.md']);
    expect(await runCli(['discover'], root)).toEqual(profile);
    expect(await git(root, ['status', '--porcelain', '--untracked-files=all'])).toBe('?? AGENTS.md\n?? package.json'.trim());
    await expect(runCli(['discover', 'extra'], root)).rejects.toThrow('no arguments');
  });
  it('previews a task prompt without a model call or a state change', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    const before = await readFile(path.join(root, '.flow/state/demo.json'), 'utf8');
    const preview = await runCli(['context', 'demo', 'T1'], root) as {
      prompt: string; included: string[]; omitted: string[]; overBudget: boolean; estimatedTokens: number;
    };
    expect(preview.included.slice(0, 6)).toEqual(['policy', 'role', 'skill', 'task', 'checks', 'output-rules']);
    expect(preview.prompt).toContain('"owns":["example.txt"]');
    expect(preview.estimatedTokens).toBeGreaterThan(0);
    expect(await readFile(path.join(root, '.flow/state/demo.json'), 'utf8')).toBe(before);
    await expect(runCli(['context', 'demo', 'T9'], root)).rejects.toThrow('Unknown task');
    await expect(runCli(['context', 'demo'], root)).rejects.toThrow('Usage');
  });
  it('records manual attestations bound to plan hash and HEAD', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    await expect(runCli(['attest', 'demo', 'human-review', '--confirm'], root)).rejects.toThrow('approve the plan first');
    await runCli(['approve', 'demo'], root);
    await expect(runCli(['attest', 'demo', 'human-review'], root)).rejects.toThrow('requires --confirm');
    await expect(runCli(['attest', 'demo', 'human-review', '--task', 'T1'], root)).rejects.toThrow('requires --confirm');
    await expect(runCli(['attest', 'demo', 'human-review', '--confirm', '--bogus'], root)).rejects.toThrow('Usage');
    await expect(runCli(['attest', 'demo', 'human-review', '--task', 'T9', '--confirm'], root)).rejects.toThrow('Unknown task');
    await expect(runCli(['attest', 'demo', 'missing', '--confirm'], root)).rejects.toThrow('Unknown check');
    const head = await git(root, ['rev-parse', 'HEAD']);
    const result = await runCli(['attest', 'demo', 'human-review', '--confirm'], root) as {
      attestation: Record<string, unknown>; status: string;
    };
    expect(result.status).toBe('approved');
    const stored = await new JsonStore(root).read('state/demo.json') as { planHash: string; attestations: unknown[] };
    expect(stored.attestations).toHaveLength(1);
    expect(stored.attestations[0]).toMatchObject({
      checkId: 'human-review', taskId: null, commit: head, planHash: stored.planHash,
    });
    expect(result.attestation).toEqual(stored.attestations[0]);
    await expect(runCli(['attest', 'demo', 'human-review', '--confirm'], root)).rejects.toThrow('already');
    await runCli(['attest', 'demo', 'human-review', '--task', 'T1', '--confirm'], root);
    expect(await runCli(['status', 'demo'], root)).toHaveProperty('attestations.length', 2);
    expect(await readJournal(new JsonStore(root), 'demo')).toHaveLength(2);
  });
  it('status does not repair a journal left behind by a crash', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    await runCli(['approve', 'demo'], root);
    const file = path.join(root, '.flow/state/demo.jsonl');
    const first = (await readFile(file, 'utf8')).split('\n')[0]!;
    await writeFile(file, `${first}\n`);
    expect(await runCli(['status', 'demo'], root)).toHaveProperty('status', 'approved');
    expect(await readFile(file, 'utf8')).toBe(`${first}\n`);
  });
  it('refuses to attest a non-manual check', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    const store = new JsonStore(root);
    await store.write('config.json', { ...defaultConfig(), checks: { ...defaultConfig().checks, unit: {
      executable: 'node', args: [], cwd: '.', timeoutSeconds: 1, evidence: { type: 'exit-code' },
    } } });
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    await runCli(['approve', 'demo'], root);
    await expect(runCli(['attest', 'demo', 'unit', '--confirm'], root)).rejects.toThrow('manual');
  });
});
describe('M3 slice 6: providers, verify and review through runCli', { timeout: 180_000 }, () => {
  const unit: Check = {
    executable: process.execPath, args: ['-e', 'process.exit(0)'], cwd: '.', timeoutSeconds: 30, evidence: { type: 'exit-code' },
  };
  const taskReport = (taskId: string) => ({
    schemaVersion: 1, taskId, outcome: 'done', summary: 'done', filesClaimed: [], evidence: [], concerns: [],
    stopReason: null, blockerCode: null,
  });
  const goodPlan = (base: string, risk = 'normal') => ({
    schemaVersion: 2, id: 'ignored', goal: 'Add a file', baseCommit: base, decisions: [],
    tasks: [{
      id: 'T1', title: 'Add the file', kind: 'implement', role: 'developer', dependsOn: [], owns: ['src/added.ts'],
      readFirst: [], acceptanceCriteria: ['The file exists'], checks: ['unit', 'human-review'], risk, tier: 'balanced',
    }],
  });
  // One inline adapter plays planner, developer and reviewer for every provider id.
  function crew(root: string, review: Reply, requests: AgentRequest[], risk = 'normal') {
    return { adapter: () => scriptedAdapter(async request => {
      if (request.role === 'planner') return { output: goodPlan(await git(root, ['rev-parse', 'HEAD']), risk) };
      if (request.role === 'developer') {
        await mkdir(path.join(request.cwd, 'src'), { recursive: true });
        await writeFile(path.join(request.cwd, 'src/added.ts'), 'export const added = 1;\n');
        return { output: taskReport(request.taskId) };
      }
      return review;
    }, requests) };
  }
  async function built(risk = 'normal', review: Reply = { output: { schemaVersion: 1, taskId: 'demo', findings: [] } }) {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    const store = new JsonStore(root);
    await store.write('config.json', { ...defaultConfig(), checks: { ...defaultConfig().checks, unit } });
    const requests: AgentRequest[] = [];
    const deps = crew(root, review, requests, risk);
    await runCli(['plan', 'Add a file', '--provider', 'claude', '--id', 'demo'], root, deps);
    await runCli(['approve', 'demo'], root);
    const outcome = await runCli(['build', 'demo', '--provider', 'codex'], root, deps);
    expect(outcome).toMatchObject({ status: 'built' });
    return { root, deps, requests, store };
  }

  it('rejects malformed plan, build and verify commands', async () => {
    const root = await tempRoot();
    for (const [args, usage] of [
      [['plan', 'Goal', '--provider', 'claude'], 'Usage: flow plan'],
      [['plan', 'Goal', '--id', 'demo', '--provider'], 'Usage: flow plan'],
      [['plan', 'Goal', '--provider', 'claude', '--name', 'demo'], 'Usage: flow plan'],
      [['build', 'demo'], 'Usage: flow build'],
      [['build', 'demo', '--provider'], 'Usage: flow build'],
      [['verify'], 'Usage: flow verify'],
      [['verify', 'demo', '--review'], 'Usage: flow verify'],
      [['verify', 'demo', '--provider', 'claude'], 'Usage: flow verify'],
      [['verify', 'demo', '--review', '--review', '--provider', 'claude'], 'Usage: flow verify'],
      [['verify', 'demo', '--bogus'], 'Usage: flow verify'],
    ] as [string[], string][]) {
      await expect(runCli(args, root), args.join(' ')).rejects.toThrow(usage);
    }
    await expect(runCli(['verify', '../escape'], root)).rejects.toThrow();
    await expect(runCli(['plan', 'Goal', '--provider', 'bad id', '--id', 'demo'], root)).rejects.toThrow();
    const help = await runCli(['--help'], root) as string;
    expect(help).toContain('flow verify');
    expect(help).toContain('--review');
  });

  it('reports unconfigured providers for build and verify before any call', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await runCli(['plan', 'Demo', '--provider', 'fake', '--id', 'demo'], root);
    await runCli(['approve', 'demo'], root);
    const before = await readFile(path.join(root, '.flow/state/demo.json'), 'utf8');
    await expect(runCli(['build', 'demo', '--provider', 'claude'], root)).rejects.toThrow('Provider claude is not configured');
    await expect(runCli(['build', 'demo', '--provider', 'nope'], root)).rejects.toThrow('Unknown provider: nope');
    await expect(runCli(['verify', 'demo'], root)).rejects.toThrow('built plan');
    await expect(runCli(['verify', 'demo', '--review', '--provider', 'codex'], root)).rejects.toThrow('Provider codex is not configured');
    expect(await readFile(path.join(root, '.flow/state/demo.json'), 'utf8')).toBe(before);
  });

  it('plans, builds, attests and verifies end to end with injected providers', async () => {
    const { root, deps, requests, store } = await built();
    await expect(runCli(['verify', 'demo'], root, deps)).rejects.toThrow('human-review/T1');
    await runCli(['attest', 'demo', 'human-review', '--confirm'], root);
    const result = await runCli(['verify', 'demo', '--review', '--provider', 'claude'], root, deps) as {
      status: string; stop: null; review: { findings: Record<string, number>; report: string };
    };
    expect(result).toMatchObject({ status: 'complete', stop: null, review: { findings: { low: 0, high: 0 }, report: '.flow/reports/demo-review.json' } });
    expect(requests.map(request => (request.outputSchema as { $schema?: string }).$schema)).toEqual([
      'http://json-schema.org/draft-07/schema#',
      'http://json-schema.org/draft-07/schema#',
      'http://json-schema.org/draft-07/schema#',
    ]);
    expect(await runCli(['status', 'demo'], root)).toHaveProperty('status', 'complete');
    const reviewRequest = requests.find(request => request.role === 'reviewer')!;
    expect(reviewRequest).toMatchObject({ taskId: 'review', access: 'read-only', tier: 'balanced', allowedMcpServers: [] });
    expect(reviewRequest.prompt).toContain('+++ b/src/added.ts');
    expect(reviewRequest.prompt).toContain('# Plan summary');
    expect(reviewRequest.prompt).toContain('"check":"unit"');
    expect(await store.read('reports/demo-review.json')).toMatchObject({ report: { taskId: 'demo', findings: [] } });
    expect((await readJournal(store, 'demo')).map(item => item.event).slice(-3)).toEqual(['start-verify', 'verify-passed', 'complete']);
    expect(await git(root, ['status', '--porcelain'])).toBe('');
  });

  it('refuses to build without a Git identity before any call, and builds once it is set', async () => {
    const root = await fixtureRepo();
    await runCli(['init'], root);
    await new JsonStore(root).write('config.json', { ...defaultConfig(), checks: { ...defaultConfig().checks, unit } });
    const requests: AgentRequest[] = [];
    const deps = crew(root, {}, requests);
    await runCli(['plan', 'Add a file', '--provider', 'claude', '--id', 'demo'], root, deps);
    await runCli(['approve', 'demo'], root);
    // Git rejects a name of only punctuation, whatever the global configuration says.
    await git(root, ['config', 'user.name', ',']);
    const before = await readFile(path.join(root, '.flow/state/demo.json'), 'utf8');
    for (const command of ['build', 'resume']) {
      await expect(runCli([command, 'demo', '--provider', 'codex'], root, deps)).rejects.toThrow('no usable commit identity');
    }
    expect(requests).toHaveLength(1);
    expect(await readFile(path.join(root, '.flow/state/demo.json'), 'utf8')).toBe(before);
    await git(root, ['config', 'user.name', 'Flow Fixture']);
    const result = await runCli(['build', 'demo', '--provider', 'codex'], root, deps);
    expect(result).toMatchObject({ status: 'built' });
    expect(exitCodeFor('build', result)).toBe(0);
  });

  it('verifies without a review when no task is sensitive, and refuses a repeat run', async () => {
    const { root, deps } = await built();
    await runCli(['attest', 'demo', 'human-review', '--task', 'T1', '--confirm'], root);
    expect(await runCli(['verify', 'demo'], root, deps)).toMatchObject({ status: 'complete', evidence: 3 });
    await expect(runCli(['verify', 'demo'], root, deps)).rejects.toThrow('built plan');
  });

  it('requires --review for a sensitive plan and blocks on a high finding', async () => {
    const high = { output: { schemaVersion: 1, taskId: 'demo', findings: [
      { severity: 'high', file: 'src/added.ts', reason: 'unsafe', evidence: 'line 1' }] } };
    const { root, deps } = await built('sensitive', high);
    await runCli(['attest', 'demo', 'human-review', '--confirm'], root);
    const before = await readFile(path.join(root, '.flow/state/demo.json'), 'utf8');
    await expect(runCli(['verify', 'demo'], root, deps)).rejects.toThrow('--review');
    expect(await readFile(path.join(root, '.flow/state/demo.json'), 'utf8')).toBe(before);
    const result = await runCli(['verify', 'demo', '--review', '--provider', 'claude'], root, deps) as {
      status: string; stop: { reason: string }; review: { findings: { high: number } };
    };
    expect(result).toMatchObject({ status: 'blocked', stop: { reason: 'decision' }, review: { findings: { high: 1 } } });
    expect(exitCodeFor('verify', result)).toBe(2);
    // Reading a blocked plan is not a failure.
    expect(exitCodeFor('status', await runCli(['status', 'demo'], root))).toBe(0);
  });
});

it('doctor reports advertised flags without claiming verified capabilities', async () => {
  const root = await tempRoot();
  const result = await doctor(root, async request => ({
    reason: request.executable === 'claude' ? 'spawn-error' : 'exit',
    exitCode: request.executable === 'claude' ? null : 0,
    stdout: request.args.includes('--version') ? 'fixture 1.0' : '--json --output-schema --sandbox',
    stderr: '', durationMs: 0, cleanup: 'not-needed',
  }));
  expect(result.liveExecutionEnabled).toBe(false);
  expect(result.probes.find(probe => probe.id === 'claude')?.available).toBe(false);
  expect(result.probes.find(probe => probe.id === 'codex')?.advertisedFlags).toHaveLength(3);
  expect(result.probes.every(probe => !probe.securityVerified)).toBe(true);
});
