import { describe, expect, it } from 'vitest';
import { readFile, symlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../src/core/contracts/schemas.js';
import { attestationSchema, configSchema, evidenceRecordSchema, executionResultSchema, journalEventSchema, parseState, planSchema, projectProfileSchema, schemas, stateSchema, taskReportSchema, usageSchema } from '../src/core/contracts/schemas.js';
import { validateConfig, validatePlan } from '../src/core/policy/validate.js';
import { approve, assertBinding, draftState, hash } from '../src/core/state/approval.js';
import { defaultConfig, samplePlan, tempRoot } from './helpers.js';

describe('provider settings in the config', () => {
  const settings = () => ({
    executable: '/opt/tools/claude', home: '/home/flow', configDirectory: '/home/flow/.cfg',
    models: { economy: 'model-e', balanced: 'vendor/model:b-1.2', advanced: 'model_a' },
  });
  const withProviders = (providers: unknown) => ({ ...defaultConfig(), providers });
  it('defaults to no providers and accepts a config without the field', () => {
    expect(defaultConfig().providers).toEqual({});
    const without: Record<string, unknown> = { ...defaultConfig() };
    delete without.providers;
    expect(configSchema.parse(without).providers).toBeUndefined();
  });
  it('accepts POSIX and Windows absolute paths, valid models and hook hashes', () => {
    const parsed = configSchema.parse(withProviders({
      claude: settings(),
      codex: { ...settings(), executable: 'C:\\tools\\codex.exe', home: '\\\\host\\share\\home', reviewedHookHashes: ['a'.repeat(64)] },
    }));
    expect(parsed.providers?.codex?.reviewedHookHashes).toEqual(['a'.repeat(64)]);
  });
  it.each([
    ['a relative executable', { ...settings(), executable: 'claude' }],
    ['a relative home', { ...settings(), home: 'home/flow' }],
    ['a dot-relative config directory', { ...settings(), configDirectory: './cfg' }],
    ['a NUL in a path', { ...settings(), home: '/home/\0flow' }],
    ['an over-long path', { ...settings(), home: `/${'a'.repeat(1024)}` }],
    ['a model with a space', { ...settings(), models: { ...settings().models, economy: 'bad model' } }],
    ['a model with a shell character', { ...settings(), models: { ...settings().models, economy: 'm;rm' } }],
    ['a model starting with a dash', { ...settings(), models: { ...settings().models, economy: '--flag' } }],
    ['an empty model', { ...settings(), models: { ...settings().models, advanced: '' } }],
    ['an over-long model', { ...settings(), models: { ...settings().models, advanced: 'm'.repeat(129) } }],
    ['a missing tier', { ...settings(), models: { economy: 'a', balanced: 'b' } }],
    ['an unknown setting', { ...settings(), extra: 1 }],
    ['an unknown model tier', { ...settings(), models: { ...settings().models, premium: 'x' } }],
    ['hook hashes on claude', { ...settings(), reviewedHookHashes: [] }],
  ])('rejects %s', (_name, claude) => {
    expect(() => configSchema.parse(withProviders({ claude }))).toThrow();
  });
  it.each([
    ['a short hash', ['abc']], ['an uppercase hash', ['A'.repeat(64)]], ['a non-string hash', [1]],
  ])('rejects %s for codex', (_name, reviewedHookHashes) => {
    expect(() => configSchema.parse(withProviders({ codex: { ...settings(), reviewedHookHashes } }))).toThrow();
  });
  it('rejects an unknown provider and unknown fields', () => {
    expect(() => configSchema.parse(withProviders({ gemini: settings() }))).toThrow();
    expect(() => configSchema.parse({ ...withProviders({}), extra: 1 })).toThrow();
  });
  it('validateConfig applies the same checks and refuses script wrappers', async () => {
    const root = await tempRoot();
    await expect(validateConfig(withProviders({ claude: settings() }), root)).resolves.toHaveProperty('providers.claude.home', '/home/flow');
    await expect(validateConfig(withProviders({ claude: { ...settings(), executable: 'claude' } }), root)).rejects.toThrow();
    await expect(validateConfig(withProviders({ claude: { ...settings(), executable: '/opt/claude.cmd' } }), root))
      .rejects.toThrow('native binary');
  });
  it('changes the config hash, so approval is invalidated', () => {
    expect(hash(configSchema.parse(withProviders({ claude: settings() })))).not.toBe(hash(configSchema.parse(defaultConfig())));
  });
});

describe('strict versioned contracts', () => {
  it('validates the default config and plan without inventing usage', () => {
    expect(Object.keys(configSchema.parse(defaultConfig()).checks)).toEqual(['human-review']);
    expect(planSchema.parse(samplePlan()).schemaVersion).toBe(2);
    expect(usageSchema.parse({ inputTokens: null, outputTokens: null, cachedInputTokens: null,
      reasoningTokens: null, estimatedCostUsd: null }).inputTokens).toBeNull();
  });
  it('requires a bounded list of safe protected branch names', () => {
    expect(defaultConfig().branches.protected).toEqual(['main', 'master', 'develop', 'development', 'staging', 'production']);
    const withBranches = (list: unknown) => ({ ...defaultConfig(), branches: { protected: list } });
    expect(configSchema.parse(withBranches(['release/1.x', 'a_b.c-d'])).branches.protected).toHaveLength(2);
    const without: Record<string, unknown> = { ...defaultConfig() };
    delete without.branches;
    expect(() => configSchema.parse(without)).toThrow();
    expect(() => configSchema.parse({ ...defaultConfig(), branches: { protected: ['main'], extra: 1 } })).toThrow();
    for (const bad of [[], Array.from({ length: 33 }, (_, index) => `b${index}`), ['-main'], ['/main'], ['a..b'],
      ['has space'], [''], ['x'.repeat(256)], ['semi;colon'], [7]]) {
      expect(() => configSchema.parse(withBranches(bad)), JSON.stringify(bad)).toThrow();
    }
  });
  it.each([
    { ...samplePlan(), schemaVersion: 1 }, { ...samplePlan(), unexpected: true },
    { ...samplePlan(), tasks: [{ ...samplePlan().tasks[0], kind: 'debug' }] },
    { ...samplePlan(), tasks: [{ ...samplePlan().tasks[0], kind: undefined }] },
    { ...samplePlan(), baseCommit: 'HEAD' },
    { ...samplePlan(), tasks: [{ ...samplePlan().tasks[0], role: 'wizard' }] },
    { ...samplePlan(), tasks: [{ ...samplePlan().tasks[0], risk: 'low' }] },
    { ...samplePlan(), tasks: [{ ...samplePlan().tasks[0], tier: 'super' }] },
  ])('rejects malformed plans %#', input => expect(() => planSchema.parse(input)).toThrow());
  it('rejects incomplete usage and invalid reports', () => {
    expect(() => usageSchema.parse({})).toThrow();
    expect(() => executionResultSchema.parse({ status: 'ok', output: {}, durationMs: 0 })).toThrow();
    expect(() => taskReportSchema.parse({ outcome: 'done', taskId: 'T1' })).toThrow();
    expect(() => configSchema.parse({ ...defaultConfig(), mcp: { enabledServers: [], token: 'synthetic' } })).toThrow();
  });
  it('exports strict JSON schemas from the same source without artifact drift', async () => {
    for (const [name, schema] of Object.entries(schemas)) {
      const json = z.toJSONSchema(schema, { target: 'draft-7' });
      expect(json.type).toBe('object');
      expect(json.additionalProperties).toBe(false);
      expect(JSON.parse(await readFile(new URL(`../schemas/${name}.schema.json`, import.meta.url), 'utf8'))).toEqual(json);
    }
  });
  it('rejects duplicate ids, unknown dependencies/checks and cycles', async () => {
    const root = await tempRoot();
    const plan = samplePlan();
    await expect(validatePlan({ ...plan, tasks: [plan.tasks[0], plan.tasks[0]] }, defaultConfig(), root)).rejects.toThrow('Duplicate');
    await expect(validatePlan({ ...plan, tasks: [{ ...plan.tasks[0], dependsOn: ['missing'] }] }, defaultConfig(), root)).rejects.toThrow('Unknown dependency');
    await expect(validatePlan({ ...plan, tasks: [{ ...plan.tasks[0], checks: ['unit'] }] }, defaultConfig(), root)).rejects.toThrow('Unknown check');
    await expect(validatePlan({ ...plan, tasks: [{ ...plan.tasks[0], dependsOn: ['T1'] }] }, defaultConfig(), root)).rejects.toThrow('cycle');
    await expect(validatePlan({ ...plan, tasks: [
      { ...plan.tasks[0], id: 'T1', dependsOn: ['T2'] },
      { ...plan.tasks[0], id: 'T2', dependsOn: ['T1'] },
    ] }, defaultConfig(), root)).rejects.toThrow('cycle');
    await expect(validatePlan({ ...plan, tasks: [
      plan.tasks[0], { ...plan.tasks[0], id: 'T2', dependsOn: ['T1'] },
    ] }, defaultConfig(), root)).resolves.toHaveProperty('tasks.length', 2);
  });
  it('accepts explicit native check definitions but rejects shell wrappers', async () => {
    const root = await tempRoot();
    const withExecutable = (executable: string) => ({ ...defaultConfig(), checks: {
      unit: { executable, args: ['test'], cwd: '.', timeoutSeconds: 120, evidence: { type: 'exit-code' } },
    } });
    await expect(validateConfig(withExecutable('node'), root)).resolves.toHaveProperty('checks.unit');
    for (const exe of ['bash', 'cmd.exe', 'npm.cmd', 'pwsh.exe', 'node; evil']) {
      await expect(validateConfig(withExecutable(exe), root)).rejects.toThrow();
    }
  });
});

const manual = { evidence: { type: 'manual', checklist: ['Looked at it'] } };
const proc = (evidence: unknown) => ({ executable: 'node', args: [], cwd: '.', timeoutSeconds: 5, evidence });
const metric = (over: object = {}) => proc({ type: 'metric', file: 'out/m.json', pointer: '/score', comparison: '>=', threshold: 0.5, ...over });
// Cast: tests deliberately feed malformed checks to validateConfig; validatePlan gets valid ones.
const configWith = (checks: Record<string, unknown>) => ({ ...defaultConfig(), checks }) as Config;
const taskOf = (kind: string, role: string, owns: string[], checks: string[]) =>
  ({ ...samplePlan().tasks[0], kind, role, owns, checks });
const planOf = (task: unknown) => ({ ...samplePlan(), tasks: [task] });
const allChecks = configWith({ 'human-review': manual, unit: proc({ type: 'exit-code' }), score: metric() });

describe('check evidence contracts', () => {
  it('accepts exit-code, metric and manual checks and rejects malformed ones', async () => {
    const root = await tempRoot();
    await expect(validateConfig(allChecks, root)).resolves.toHaveProperty('checks.score');
    const bad: unknown[] = [
      { executable: 'node', args: [], cwd: '.', timeoutSeconds: 5 },
      { ...manual, executable: 'node' }, { ...manual, args: [] }, { ...manual, cwd: '.' }, { ...manual, timeoutSeconds: 1 },
      proc({ type: 'manual', checklist: ['x'] }),
      { evidence: { type: 'manual', checklist: [] } }, { evidence: { type: 'manual', checklist: [''] } },
      { evidence: { type: 'manual', checklist: Array(33).fill('x') } },
      proc({ type: 'exit-code', extra: 1 }),
      metric({ comparison: '>' }), metric({ threshold: Infinity }), metric({ threshold: '1' }),
    ];
    for (const check of bad) await expect(validateConfig(configWith({ c: check }), root)).rejects.toThrow();
  });
  it.each(['', '/a', '/a/b', '/a~0b/~1c', '/'])('accepts JSON Pointer %j', async pointer => {
    await expect(validateConfig(configWith({ m: metric({ pointer }) }), await tempRoot())).resolves.toBeDefined();
  });
  it.each(['a', '~', '/a~', '/a~2', '/a~b', `/${'a'.repeat(256)}`])('rejects JSON Pointer %j', async pointer => {
    await expect(validateConfig(configWith({ m: metric({ pointer }) }), await tempRoot())).rejects.toThrow();
  });
  it.each(['/abs.json', '../m.json', 'a/../m.json', '.flow/m.json', '.git/m.json', 'a\\m.json', 'm.pem'])('rejects metric file %s', async file => {
    await expect(validateConfig(configWith({ m: metric({ file }) }), await tempRoot())).rejects.toThrow();
  });
  it('rejects a metric file below a symlink or junction', async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await symlink(outside, path.join(root, 'out'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(validateConfig(configWith({ m: metric() }), root)).rejects.toThrow('Symlink');
  });
  it('validates process fields only for process checks', async () => {
    const root = await tempRoot();
    await expect(validateConfig(configWith({ c: { ...proc({ type: 'exit-code' }), executable: 'bash' } }), root)).rejects.toThrow('native executable');
    await expect(validateConfig(configWith({ c: manual }), root)).resolves.toBeDefined();
  });
});

describe('task kinds', () => {
  const ok = [
    taskOf('implement', 'developer', ['src/a.ts'], ['unit']), taskOf('implement', 'tester', ['src/a.ts', 'src/b.ts'], ['human-review']),
    taskOf('spike', 'planner', ['docs/spike.md'], ['human-review']),
    taskOf('experiment', 'developer', ['src/a.ts'], ['score']), taskOf('experiment', 'developer', ['src/a.ts'], ['unit', 'score']),
    taskOf('docs', 'developer', ['README.md'], ['human-review']), taskOf('docs', 'developer', ['README.md'], ['unit']),
    taskOf('ops', 'planner', ['docs/runbook.md'], ['human-review']),
  ];
  it.each(ok.map(t => [`${t.kind}/${t.role}`, t] as const))('accepts %s', async (_name, task) => {
    await expect(validatePlan(planOf(task), allChecks, await tempRoot())).resolves.toBeDefined();
  });
  const allowed: Record<string, string[]> = { implement: ['developer', 'tester'], spike: ['planner'],
    experiment: ['developer'], docs: ['developer'], ops: ['planner'] };
  const pairs = Object.keys(allowed).flatMap(kind => ['planner', 'developer', 'reviewer', 'tester', 'security-auditor']
    .filter(role => !allowed[kind]?.includes(role)).map(role => [kind, role] as const));
  it.each(pairs)('rejects %s task with role %s and names the task', async (kind, role) => {
    const md = kind === 'spike' || kind === 'ops';
    const task = taskOf(kind, role, [md ? 'docs/a.md' : 'src/a.ts'], [md ? 'human-review' : 'score']);
    await expect(validatePlan(planOf(task), allChecks, await tempRoot())).rejects.toThrow(/T1.*role/);
  });
  it.each([
    taskOf('spike', 'planner', ['docs/a.md', 'docs/b.md'], ['human-review']),
    taskOf('spike', 'planner', ['docs/a.txt'], ['human-review']),
    taskOf('spike', 'planner', ['docs/a.md'], []),
    taskOf('spike', 'planner', ['docs/a.md'], ['unit']),
    taskOf('spike', 'planner', ['docs/a.md'], ['human-review', 'unit']),
    taskOf('ops', 'planner', ['infra/main.tf'], ['human-review']),
    taskOf('ops', 'planner', ['docs/a.md'], ['score']),
    taskOf('experiment', 'developer', ['src/a.ts'], ['unit']),
    taskOf('experiment', 'developer', ['src/a.ts'], []),
    taskOf('experiment', 'developer', ['src/a.ts'], ['human-review']),
    taskOf('docs', 'developer', ['README.md'], []),
    taskOf('implement', 'developer', ['src/a.ts'], []),
  ])('rejects owns/evidence violation %#', async task => {
    await expect(validatePlan(planOf(task), allChecks, await tempRoot())).rejects.toThrow(/T1/);
  });
});

describe('version 1 records', () => {
  it('fails closed for config and plan with a helpful message', async () => {
    const root = await tempRoot();
    await expect(validateConfig({ ...defaultConfig(), schemaVersion: 1, checks: {} }, root)).rejects.toThrow('schema version 1');
    await expect(validatePlan({ ...samplePlan(), schemaVersion: 1 }, defaultConfig(), root)).rejects.toThrow('schema version 1');
    await expect(validateConfig({ ...defaultConfig(), schemaVersion: 1, checks: {} }, root)).rejects.toThrow('flow init');
    await expect(validatePlan({ ...samplePlan(), schemaVersion: 1 }, defaultConfig(), root)).rejects.toThrow('new plan id');
  });
  it('fails closed for state', () => {
    expect(() => parseState({ ...draftState(samplePlan(), defaultConfig(), '2026-12-09T00:00:00.000Z'), schemaVersion: 1 })).toThrow('schema version 1');
    expect(parseState(draftState(samplePlan(), defaultConfig(), '2026-12-09T00:00:00.000Z')).status).toBe('draft');
  });
});

describe('state v2', () => {
  const record = { checkId: 'unit', taskId: 'T1', type: 'exit-code', outcome: 'pass', exitCode: 0,
    metricValue: null, commit: 'a'.repeat(40), recordedAt: '2026-12-09T00:00:00.000Z' };
  const attestation = { checkId: 'human-review', taskId: null, items: ['ok'], planHash: 'b'.repeat(64),
    commit: 'a'.repeat(40), attestedAt: '2026-12-09T00:00:00.000Z' };
  it('drafts start with empty arrays and the schema map exports the new records', () => {
    const state = draftState(samplePlan(), defaultConfig(), '2026-12-09T00:00:00.000Z');
    expect(state).toMatchObject({
      schemaVersion: 2, evidence: [], attestations: [], approval: null, seq: 0, expectedHead: 'a'.repeat(40), stop: null,
      tasks: [{ id: 'T1', status: 'pending', attempts: 0, commit: null }],
      lastEvent: { seq: 0, event: 'draft', from: null, to: 'draft', taskId: null, stop: null },
    });
    expect(schemas).toHaveProperty('journal-event', journalEventSchema);
    expect(schemas).toHaveProperty('evidence-record', evidenceRecordSchema);
    expect(schemas).toHaveProperty('attestation', attestationSchema);
  });
  it('validates project profiles strictly and exports them', () => {
    const profile = {
      schemaVersion: 1, key: 'c'.repeat(64), truncated: false, fileCount: 2,
      modules: [{ path: '.', ecosystem: 'node', manifests: ['package.json'] }], ci: [], instructions: ['AGENTS.md'],
    };
    expect(projectProfileSchema.parse(profile)).toEqual(profile);
    expect(() => projectProfileSchema.parse({ ...profile, extra: true })).toThrow();
    expect(() => projectProfileSchema.parse({ ...profile, key: 'short' })).toThrow();
    expect(() => projectProfileSchema.parse({ ...profile, fileCount: -1 })).toThrow();
    expect(schemas).toHaveProperty('project-profile', projectProfileSchema);
  });
  it('validates evidence and attestation records strictly', () => {
    expect(evidenceRecordSchema.parse(record)).toEqual(record);
    expect(attestationSchema.parse(attestation)).toEqual(attestation);
    for (const bad of [{ ...record, outcome: 'maybe' }, { ...record, extra: 1 }, { ...record, metricValue: Infinity },
      { ...record, exitCode: 1.5 }, { ...record, recordedAt: 'yesterday' }, { ...record, type: 'artifact' }]) {
      expect(() => evidenceRecordSchema.parse(bad)).toThrow();
    }
    for (const bad of [{ ...attestation, items: [] }, { ...attestation, items: Array(33).fill('x') }, { ...attestation, extra: 1 }]) {
      expect(() => attestationSchema.parse(bad)).toThrow();
    }
    const draft = draftState(samplePlan(), defaultConfig(), '2026-12-09T00:00:00.000Z');
    expect(() => stateSchema.parse({ ...draft, evidence: Array(1025).fill(record) })).toThrow();
    expect(() => stateSchema.parse({ ...draft, attestations: Array(257).fill(attestation) })).toThrow();
  });
  it.each(['approved', 'running', 'built', 'verifying', 'verified', 'blocked', 'complete'] as const)('requires a valid approval for %s', status => {
    const plan = samplePlan();
    const config = defaultConfig();
    const draft = draftState(plan, config, '2026-12-09T00:00:00.000Z');
    const approved = approve(draft, plan, config, plan.baseCommit, '2026-12-09T00:00:00Z');
    expect(() => assertBinding({ ...approved, status }, plan, config, plan.baseCommit)).not.toThrow();
    expect(() => assertBinding({ ...approved, status, approval: null }, plan, config, plan.baseCommit)).toThrow();
    expect(() => assertBinding({ ...draft, status }, plan, config, plan.baseCommit)).toThrow();
  });
});

describe('journal event and task progress', () => {
  const event = { seq: 0, at: '2026-12-09T00:00:00.000Z', event: 'draft', from: null, to: 'draft',
    taskId: null, stop: null, head: 'a'.repeat(40) };
  it('validates strictly', () => {
    expect(journalEventSchema.parse(event)).toEqual(event);
    for (const bad of [{ ...event, seq: -1 }, { ...event, event: 'nope' }, { ...event, extra: 1 }, { ...event, at: 'x' },
      { ...event, stop: 'oops' }, { ...event, head: 'abc' }]) {
      expect(() => journalEventSchema.parse(bad)).toThrow();
    }
    const draft = draftState(samplePlan(), defaultConfig(), '2026-12-09T00:00:00.000Z');
    expect(() => stateSchema.parse({ ...draft, tasks: [{ id: 'T1', status: 'pending', attempts: 3, commit: null }] })).toThrow();
    expect(() => stateSchema.parse({ ...draft, tasks: Array(257).fill(draft.tasks[0]) })).toThrow();
    expect(() => stateSchema.parse({ ...draft, stop: { reason: 'crash', taskId: null, detail: 'x' } })).toThrow();
  });
  it('approve bumps seq and records an approve event; HEAD rule depends on status', () => {
    const plan = samplePlan();
    const config = defaultConfig();
    const approved = approve(draftState(plan, config, '2026-12-09T00:00:00.000Z'), plan, config, plan.baseCommit, '2026-12-09T00:00:01.000Z');
    expect(approved).toMatchObject({ seq: 1, lastEvent: { seq: 1, event: 'approve', from: 'draft', to: 'approved' } });
    const moved = { ...approved, status: 'running' as const, expectedHead: 'b'.repeat(40) };
    expect(() => assertBinding(moved, plan, config, plan.baseCommit)).toThrow('run reconciliation');
    expect(() => assertBinding(moved, plan, config, 'b'.repeat(40))).not.toThrow();
    expect(() => assertBinding(approved, plan, config, 'b'.repeat(40))).toThrow('HEAD changed');
  });
});

describe('approval integrity', () => {
  it('round trips draft to approved and refuses repeated transition', () => {
    const plan = samplePlan();
    const config = defaultConfig();
    const draft = draftState(plan, config, '2026-12-09T00:00:00.000Z');
    const approved = approve(draft, plan, config, plan.baseCommit, '2026-11-29T00:00:00.000Z');
    expect(approved.status).toBe('approved');
    expect(() => assertBinding(approved, plan, config, plan.baseCommit)).not.toThrow();
    expect(() => approve(approved, plan, config, plan.baseCommit, '2026-11-29T00:00:00Z')).toThrow();
  });
  it('binds content, config and HEAD and detects altered approval records', () => {
    const plan = samplePlan();
    const config = defaultConfig();
    const draft = draftState(plan, config, '2026-12-09T00:00:00.000Z');
    const head = plan.baseCommit;
    expect(() => assertBinding(draft, { ...plan, goal: 'Altered' }, config, head)).toThrow('planHash');
    expect(() => assertBinding(draft, plan, { ...config, defaultProvider: 'other' }, head)).toThrow('configHash');
    expect(() => assertBinding(draft, plan, config, 'b'.repeat(40))).toThrow('HEAD');
    const approved = approve(draft, plan, config, head, '2026-11-29T00:00:00Z');
    expect(() => assertBinding({ ...approved, approval: { ...approved.approval!, configHash: 'c'.repeat(64) } }, plan, config, head)).toThrow('approval');
    expect(() => assertBinding({ ...approved, approval: null }, plan, config, head)).toThrow();
    expect(() => assertBinding({ ...draft, approval: approved.approval }, plan, config, head)).toThrow('Draft');
  });
  it('canonicalizes object order while preserving array order', () => {
    expect(hash({ a: 1, b: 2 })).toBe(hash({ b: 2, a: 1 }));
    expect(hash([1, 2])).not.toBe(hash([2, 1]));
  });
});
