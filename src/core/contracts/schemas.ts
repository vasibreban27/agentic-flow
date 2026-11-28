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

export const configSchema = z.strictObject({
  schemaVersion: z.literal(1),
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
  }),
  checks: z.record(idSchema, z.strictObject({
    executable: z.string().min(1).max(1024),
    args: z.array(z.string().max(8192)).max(128),
    cwd: z.string().min(1).max(1024),
    timeoutSeconds: z.number().int().min(1).max(86400),
  })),
  mcp: z.strictObject({ enabledServers: ids }),
});
export type Config = z.infer<typeof configSchema>;
export function defaultConfig(): Config {
  return configSchema.parse({
    schemaVersion: 1, defaultProvider: 'fake',
    routing: { planner: 'advanced', developer: 'balanced', reviewer: 'balanced' },
    execution: {
      maxParallel: 1, maxAttemptsPerTask: 2, maxReviewFixRounds: 1,
      maxAgentCalls: 12, maxRunMinutes: 45, taskTimeoutMinutes: 15, targetContextTokens: 6000,
    },
    checks: {}, mcp: { enabledServers: [] },
  });
}

export const taskSchema = z.strictObject({
  id: idSchema, title: text, role: roleSchema, dependsOn: ids,
  owns: paths.min(1), readFirst: paths,
  acceptanceCriteria: z.array(text).min(1).max(64), checks: ids,
  risk: z.enum(['normal', 'sensitive']), tier: tierSchema,
});
export const planSchema = z.strictObject({
  schemaVersion: z.literal(1), id: idSchema, goal: text, baseCommit: commitSchema,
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
export const stateSchema = z.strictObject({
  schemaVersion: z.literal(1), planId: idSchema, planHash: hashSchema,
  configHash: hashSchema, baseCommit: commitSchema,
  status: z.enum(['draft', 'approved']), approval: approvalSchema.nullable(),
});
export type State = z.infer<typeof stateSchema>;

// Single schema source. Provider compatibility remains an M2 fixture/live gate.
export const schemas = {
  config: configSchema, plan: planSchema, task: taskSchema, usage: usageSchema,
  'task-report': taskReportSchema, 'review-report': reviewReportSchema,
  approval: approvalSchema, state: stateSchema, 'execution-result': executionResultSchema,
};
