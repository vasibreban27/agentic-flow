import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { configSchema, executionResultSchema, planSchema, schemas, taskReportSchema, usageSchema } from '../src/core/contracts/schemas.js';
import { validateConfig, validatePlan } from '../src/core/policy/validate.js';
import { approve, assertBinding, draftState, hash } from '../src/core/state/approval.js';
import { defaultConfig, samplePlan, tempRoot } from './helpers.js';

describe('strict versioned contracts', () => {
  it('validates the default config and plan without inventing usage', () => {
    expect(configSchema.parse(defaultConfig()).checks).toEqual({});
    expect(planSchema.parse(samplePlan()).schemaVersion).toBe(1);
    expect(usageSchema.parse({ inputTokens: null, outputTokens: null, cachedInputTokens: null,
      reasoningTokens: null, estimatedCostUsd: null }).inputTokens).toBeNull();
  });
  it.each([
    { ...samplePlan(), schemaVersion: 2 }, { ...samplePlan(), unexpected: true },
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
      unit: { executable, args: ['test'], cwd: '.', timeoutSeconds: 120 },
    } });
    await expect(validateConfig(withExecutable('node'), root)).resolves.toHaveProperty('checks.unit');
    for (const exe of ['bash', 'cmd.exe', 'npm.cmd', 'pwsh.exe', 'node; evil']) {
      await expect(validateConfig(withExecutable(exe), root)).rejects.toThrow();
    }
  });
});

describe('approval integrity', () => {
  it('round trips draft to approved and refuses repeated transition', () => {
    const plan = samplePlan();
    const config = defaultConfig();
    const draft = draftState(plan, config);
    const approved = approve(draft, plan, config, plan.baseCommit, '2026-11-29T00:00:00.000Z');
    expect(approved.status).toBe('approved');
    expect(() => assertBinding(approved, plan, config, plan.baseCommit)).not.toThrow();
    expect(() => approve(approved, plan, config, plan.baseCommit, '2026-11-29T00:00:00Z')).toThrow();
  });
  it('binds content, config and HEAD and detects altered approval records', () => {
    const plan = samplePlan();
    const config = defaultConfig();
    const draft = draftState(plan, config);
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
