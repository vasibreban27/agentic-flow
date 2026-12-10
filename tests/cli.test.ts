import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import { doctor } from '../src/cli/doctor.js';
import { readJournal } from '../src/infrastructure/filesystem/journal.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { defaultConfig, fixtureRepo, git, tempRoot } from './helpers.js';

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
    await expect(runCli(['plan', 'Demo', '--provider', 'codex', '--id', 'demo'], root)).rejects.toThrow('Usage');
    for (const args of [['build', 'demo'], ['init', '--force'], ['approve', '../escape'], ['doctor', '--fix'], ['status']]) {
      await expect(runCli(args, root)).rejects.toThrow();
    }
    expect(await runCli(['--help'], root)).toContain('flow attest');
  });
  it('rejects malformed build commands', async () => {
    const root = await tempRoot();
    for (const args of [['build'], ['build', 'demo'], ['build', 'demo', '--provider', 'codex'],
      ['build', 'demo', '--provider', 'fake', '--extra'], ['build', '../escape', '--provider', 'fake']]) {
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
    expect(preview.included.slice(0, 5)).toEqual(['policy', 'role', 'skill', 'task', 'output-rules']);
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
