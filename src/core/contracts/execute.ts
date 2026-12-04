import type { z } from 'zod';
import type { AgentExecutionResult, AgentRequest, ProviderAdapter } from './adapter.js';
import { executionResultSchema, unknownUsage } from './schemas.js';

// Every caller must validate both the neutral envelope and its expected payload.
// Semantic checks (paths, dependencies, task identity) still follow this boundary.
export async function executeValidated(adapter: ProviderAdapter, request: AgentRequest,
  expected: z.ZodType, signal: AbortSignal): Promise<AgentExecutionResult> {
  const invalid: AgentExecutionResult = {
    status: 'failed', output: null, usage: { ...unknownUsage }, durationMs: 0, errorCode: 'INVALID_OUTPUT',
  };
  if (signal.aborted) return { ...invalid, status: 'cancelled', errorCode: 'PROCESS_FAILED' };
  let raw: unknown;
  try { raw = await adapter.execute(request, signal); }
  catch { return { ...invalid, status: 'blocked', errorCode: 'PROCESS_FAILED' }; }
  const envelope = executionResultSchema.safeParse(raw);
  if (!envelope.success) return invalid;
  const result = envelope.data;
  if (signal.aborted && result.status !== 'blocked') return { ...result, status: 'cancelled', output: null, errorCode: 'PROCESS_FAILED' };
  if (result.status !== 'ok') return { ...result, output: null };
  const payload = expected.safeParse(result.output);
  if (!payload.success || result.errorCode) return { ...result, status: 'failed', output: null, errorCode: 'INVALID_OUTPUT' };
  return { ...result, output: payload.data };
}
