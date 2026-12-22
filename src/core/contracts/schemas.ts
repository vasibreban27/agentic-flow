import { z } from 'zod';

export const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
export const commitSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const roleSchema = z.enum(['planner', 'developer', 'reviewer', 'tester', 'security-auditor']);
export const tierSchema = z.enum(['economy', 'balanced', 'advanced']);
const text = z.string().min(1).max(8192);
const paths = z.array(z.string().min(1).max(1024)).max(256);
const ids = z.array(idSchema).max(256);
const count = z.number().int().nonnegative();
export const errorCodeSchema = z.enum([
  'NOT_INSTALLED', 'AUTH_REQUIRED', 'RATE_LIMIT', 'TIMEOUT', 'INVALID_OUTPUT',
  'POLICY_DENIED', 'UNSUPPORTED_CAPABILITY', 'PROCESS_FAILED',
]);

// RFC 6901 JSON Pointer: empty, or segments where '~' only appears as ~0 or ~1.
const pointerSchema = z.string().max(256).regex(/^(?:\/(?:[^/~]|~[01])*)*$/);
export const evidenceTypeSchema = z.enum(['exit-code', 'metric', 'manual']);
const processEvidenceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('exit-code') }),
  z.strictObject({
    type: z.literal('metric'), file: z.string().min(1).max(1024), pointer: pointerSchema,
    comparison: z.enum(['>=', '<=', '==']), threshold: z.number().finite(),
  }),
]);
const manualEvidenceSchema = z.strictObject({
  type: z.literal('manual'), checklist: z.array(text).min(1).max(32),
});
const processCheckSchema = z.strictObject({
  executable: z.string().min(1).max(1024),
  args: z.array(z.string().max(8192)).max(128),
  cwd: z.string().min(1).max(1024),
  timeoutSeconds: z.number().int().min(1).max(86400),
  evidence: processEvidenceSchema,
});
const manualCheckSchema = z.strictObject({ evidence: manualEvidenceSchema });
export const checkSchema = z.union([processCheckSchema, manualCheckSchema]);
export type Check = z.infer<typeof checkSchema>;

// Version 1 records predate task kinds and check evidence; no migrator exists.
export function assertNotVersionOne(input: unknown, record: 'config' | 'plan' | 'state'): void {
  if (typeof input !== 'object' || input === null || !('schemaVersion' in input) || input.schemaVersion !== 1) return;
  const fresh = 're-run `flow init` in a fresh `.flow` directory';
  const action = record === 'config' ? fresh
    : record === 'plan' ? 'create a new plan with a new plan id'
      : `${fresh} or create a new plan id`;
  throw new Error(`The ${record} uses schema version 1, which is no longer supported; ${action}`);
}

const branchNameSchema = z.string().regex(/^[A-Za-z0-9._/-]{1,255}$/)
  .refine(name => !name.includes('..') && !name.startsWith('-') && !name.startsWith('/'));

// POSIX or Windows absolute path; adapters re-check against the host at runtime.
const absolutePathSchema = z.string().min(1).max(1024)
  .refine(value => !value.includes('\0') && /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\/])/.test(value), 'must be an absolute path without NUL');
const modelNameSchema = z.string().regex(/^[A-Za-z0-9._:/-]{1,128}$/).refine(name => !name.startsWith('-'), 'must not start with a dash');
const providerShape = {
  executable: absolutePathSchema, home: absolutePathSchema, configDirectory: absolutePathSchema,
  models: z.strictObject({ economy: modelNameSchema, balanced: modelNameSchema, advanced: modelNameSchema }),
};
export const providerSettingsSchema = z.strictObject(providerShape);
export const codexSettingsSchema = z.strictObject({ ...providerShape, reviewedHookHashes: z.array(hashSchema).max(64).optional() });
export type ProviderSettings = z.infer<typeof providerSettingsSchema>;
export type CodexSettings = z.infer<typeof codexSettingsSchema>;

// Remote servers only: Flow never starts a local one, because providers run those outside their sandbox.
const loopback = /^(?:127\.0\.0\.1|localhost|\[::1\])$/;
const mcpUrlSchema = z.string().min(1).max(1024).refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback.test(url.hostname)))
    && url.username === '' && url.password === '' && url.hash === ''
    && ![...url.searchParams.keys()].some(name => /token|key|secret|password|auth/i.test(name));
}, 'must be an https address (http only on this computer) without credentials');
const tokenEnvSchema = z.string().regex(/^[A-Z][A-Z0-9_]{2,127}$/)
  .refine(name => !/^(?:PATH|HOME|LANG|LC_.*|TEMP|TMP|TMPDIR|SYSTEMROOT|WINDIR|ENV|BASH_ENV|PYTHONPATH|(?:NODE|LD|DYLD|CLAUDE|ANTHROPIC|CODEX|OPENAI|DISABLE)_.*)$/.test(name), 'is a reserved variable name');
const mcpToolsSchema = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)).max(64);
export const mcpServerSchema = z.strictObject({
  url: mcpUrlSchema, purpose: z.string().min(1).max(512),
  // The name of an environment variable; the token itself is never stored.
  tokenEnv: tokenEnvSchema.nullable(),
  readTools: mcpToolsSchema, writeTools: mcpToolsSchema,
});

export const configSchema = z.strictObject({
  schemaVersion: z.literal(2),
  defaultProvider: idSchema,
  routing: z.strictObject({ planner: tierSchema, developer: tierSchema, reviewer: tierSchema }),
  execution: z.strictObject({
    maxParallel: z.number().int().min(1).max(2),
    maxAttemptsPerTask: z.number().int().min(1).max(2),
    maxReviewFixRounds: z.number().int().min(0).max(1),
    maxAgentCalls: z.number().int().min(1).max(100),
    maxRunMinutes: z.number().positive().max(1440),
    taskTimeoutMinutes: z.number().positive().max(1440),
    targetContextTokens: z.number().int().positive().max(100000),
    // Git-ignored dependency directories (e.g. node_modules) linked into parallel worktrees.
    worktreeLinks: z.array(z.string().min(1).max(1024)).max(16).optional(),
    // Directories outside the project that agents may read, e.g. a virtual environment. Never writable.
    readablePaths: z.array(absolutePathSchema).max(16).optional(),
  }),
  checks: z.record(idSchema, checkSchema),
  mcp: z.strictObject({ enabledServers: ids, servers: z.record(idSchema, mcpServerSchema).optional() }),
  branches: z.strictObject({ protected: z.array(branchNameSchema).min(1).max(32) }),
  providers: z.strictObject({ claude: providerSettingsSchema.optional(), codex: codexSettingsSchema.optional() }).optional(),
});
export type Config = z.infer<typeof configSchema>;
export function defaultConfig(): Config {
  return configSchema.parse({
    schemaVersion: 2, defaultProvider: 'fake',
    routing: { planner: 'advanced', developer: 'balanced', reviewer: 'balanced' },
    execution: {
      maxParallel: 1, maxAttemptsPerTask: 2, maxReviewFixRounds: 1,
      maxAgentCalls: 12, maxRunMinutes: 45, taskTimeoutMinutes: 15, targetContextTokens: 6000,
    },
    checks: { 'human-review': { evidence: {
      type: 'manual', checklist: ['A person reviewed the result against the acceptance criteria'],
    } } },
    mcp: { enabledServers: [] }, providers: {},
    branches: { protected: ['main', 'master', 'develop', 'development', 'staging', 'production'] },
  });
}

export const taskSchema = z.strictObject({
  id: idSchema, title: text, kind: z.enum(['implement', 'spike', 'experiment', 'docs', 'ops']), role: roleSchema, dependsOn: ids,
  owns: paths.min(1), readFirst: paths,
  acceptanceCriteria: z.array(text).min(1).max(64), checks: ids,
  risk: z.enum(['normal', 'sensitive']), tier: tierSchema,
  // External servers this task may use, and whether it may change anything there.
  mcp: z.array(z.strictObject({ server: idSchema, access: z.enum(['read', 'write']), purpose: z.string().min(1).max(512) })).max(8).optional(),
});
export const planSchema = z.strictObject({
  schemaVersion: z.literal(2), id: idSchema, goal: text, baseCommit: commitSchema,
  tasks: z.array(taskSchema).min(1).max(256),
  decisions: z.array(z.strictObject({ subject: text, decision: text, rationale: text })).max(32),
});
export type Plan = z.infer<typeof planSchema>;
export const usageSchema = z.strictObject({
  inputTokens: count.nullable(), outputTokens: count.nullable(),
  cachedInputTokens: count.nullable(), reasoningTokens: count.nullable(),
  estimatedCostUsd: z.number().nonnegative().nullable(),
});
export type Usage = z.infer<typeof usageSchema>;
export const unknownUsage: Usage = {
  inputTokens: null, outputTokens: null, cachedInputTokens: null,
  reasoningTokens: null, estimatedCostUsd: null,
};
export const executionResultSchema = z.strictObject({
  status: z.enum(['ok', 'failed', 'blocked', 'cancelled']),
  output: z.unknown(), usage: usageSchema, durationMs: z.number().nonnegative(),
  providerSessionId: z.string().min(1).max(256).optional(),
  errorCode: errorCodeSchema.optional(),
});
export const taskReportSchema = z.strictObject({
  schemaVersion: z.literal(1), taskId: idSchema,
  outcome: z.enum(['done', 'failed', 'blocked']), summary: text, filesClaimed: paths,
  evidence: z.array(z.strictObject({ criterion: text, evidence: text })).max(64),
  concerns: z.array(text).max(64),
  stopReason: z.enum(['scope', 'decision', 'blocked', 'limit']).nullable(),
  blockerCode: errorCodeSchema.nullable(),
});
export const reviewReportSchema = z.strictObject({
  schemaVersion: z.literal(1), taskId: idSchema,
  findings: z.array(z.strictObject({
    severity: z.enum(['low', 'medium', 'high', 'critical']),
    file: z.string().min(1).max(1024), reason: text, evidence: text,
  })).max(128),
});
export const approvalSchema = z.strictObject({
  schemaVersion: z.literal(1), planHash: hashSchema, configHash: hashSchema,
  baseCommit: commitSchema, approvedAt: z.iso.datetime(),
});
export const evidenceRecordSchema = z.strictObject({
  checkId: idSchema, taskId: idSchema.nullable(), type: evidenceTypeSchema,
  outcome: z.enum(['pass', 'fail', 'error']), exitCode: z.number().int().nullable(),
  metricValue: z.number().finite().nullable(), commit: commitSchema, recordedAt: z.iso.datetime(),
});
export const attestationSchema = z.strictObject({
  checkId: idSchema, taskId: idSchema.nullable(), items: z.array(text).min(1).max(32),
  planHash: hashSchema, commit: commitSchema, attestedAt: z.iso.datetime(),
});
export const stopReasonSchema = z.enum(['scope', 'decision', 'blocked', 'limit']);
export type StopReason = z.infer<typeof stopReasonSchema>;
export const planStatusSchema = z.enum(['draft', 'approved', 'running', 'built', 'verifying', 'verified', 'blocked', 'complete']);
export const taskProgressSchema = z.strictObject({
  id: idSchema, status: z.enum(['pending', 'running', 'built', 'verified', 'blocked']),
  attempts: z.number().int().min(0).max(2), commit: commitSchema.nullable(),
});
export type TaskProgress = z.infer<typeof taskProgressSchema>;
export const journalEventSchema = z.strictObject({
  seq: count, at: z.iso.datetime(),
  event: z.enum(['draft', 'approve', 'start-run', 'resume-run', 'start-task', 'task-built', 'task-verified',
    'integrate-wave', 'block', 'finish-build', 'start-fix', 'finish-fix', 'start-verify', 'verify-passed', 'complete', 'reconcile']),
  from: planStatusSchema.nullable(), to: planStatusSchema, taskId: idSchema.nullable(),
  stop: stopReasonSchema.nullable(), head: commitSchema,
});
export type JournalEvent = z.infer<typeof journalEventSchema>;
export const stateSchema = z.strictObject({
  schemaVersion: z.literal(2), planId: idSchema, planHash: hashSchema,
  configHash: hashSchema, baseCommit: commitSchema,
  status: planStatusSchema,
  approval: approvalSchema.nullable(),
  seq: count, expectedHead: commitSchema,
  stop: z.strictObject({ reason: stopReasonSchema, taskId: idSchema.nullable(), detail: text }).nullable(),
  tasks: z.array(taskProgressSchema).max(256),
  lastEvent: journalEventSchema,
  evidence: z.array(evidenceRecordSchema).max(1024),
  attestations: z.array(attestationSchema).max(256),
  // Review fix rounds used; absent in states written before `flow fix` existed.
  reviewFixes: z.number().int().min(0).max(1).optional(),
});
export type State = z.infer<typeof stateSchema>;
export function parseState(input: unknown): State {
  assertNotVersionOne(input, 'state');
  return stateSchema.parse(input);
}

// Why the last attempt of a task stopped, kept for the next attempt. Text is redacted before it is stored.
export const taskFailureSchema = z.strictObject({
  schemaVersion: z.literal(1), planId: idSchema, taskId: idSchema, attempt: z.number().int().min(1).max(2),
  detail: text,
  check: z.strictObject({ id: idSchema, stdout: z.string().max(16384), stderr: z.string().max(16384) }).nullable(),
  // Fingerprint of the changes a failed check left in the working tree; null when nothing may be continued.
  tree: hashSchema.nullable(),
});
export type TaskFailure = z.infer<typeof taskFailureSchema>;

// One entry per dispatched provider call. `started` without a result means the process was interrupted.
export const usageLedgerSchema = z.strictObject({
  schemaVersion: z.literal(1), planId: idSchema,
  entries: z.array(z.strictObject({
    seq: count, startedAt: z.iso.datetime(), phase: z.enum(['plan', 'task', 'review']), taskId: idSchema,
    role: roleSchema, tier: tierSchema, provider: idSchema,
    // The configured model name, not a model id reported by the provider.
    model: modelNameSchema.nullable(),
    outcome: z.enum(['started', 'ok', 'failed', 'blocked', 'cancelled']), errorCode: errorCodeSchema.nullable(),
    durationMs: z.number().nonnegative().nullable(), usage: usageSchema,
  })).max(1024),
});
export type UsageLedger = z.infer<typeof usageLedgerSchema>;

export const maxProfileEntries = 256;
export const ecosystemSchema = z.enum([
  'node', 'jvm', 'python', 'go', 'rust', 'dotnet', 'php', 'cmake', 'ruby', 'elixir', 'swift', 'dart',
]);
export const projectProfileSchema = z.strictObject({
  schemaVersion: z.literal(1), key: hashSchema, truncated: z.boolean(), fileCount: count,
  modules: z.array(z.strictObject({
    path: z.string().min(1).max(1024), ecosystem: ecosystemSchema,
    manifests: z.array(z.string().min(1).max(1024)).min(1).max(64),
  })).max(maxProfileEntries),
  ci: z.array(z.string().min(1).max(1024)).max(maxProfileEntries),
  instructions: z.array(z.string().min(1).max(1024)).max(maxProfileEntries),
});
export type Profile = z.infer<typeof projectProfileSchema>;
export type PlanTask = Plan['tasks'][number];

// Single schema source. Provider compatibility remains an M2 fixture/live gate.
export const schemas = {
  config: configSchema, plan: planSchema, task: taskSchema, usage: usageSchema,
  'task-report': taskReportSchema, 'review-report': reviewReportSchema,
  approval: approvalSchema, state: stateSchema, 'journal-event': journalEventSchema,
  'evidence-record': evidenceRecordSchema, attestation: attestationSchema, 'execution-result': executionResultSchema,
  'project-profile': projectProfileSchema, 'usage-ledger': usageLedgerSchema, 'task-failure': taskFailureSchema,
};
