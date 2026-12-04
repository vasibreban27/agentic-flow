import type { AgentExecutionResult } from '../../core/contracts/adapter.js';
import { unknownUsage } from '../../core/contracts/schemas.js';
import type { ProcessResult } from '../../infrastructure/process/runner.js';
import { failure, nativeError, processFailure, record, tokens } from '../shared.js';

export function parseClaude(result: ProcessResult): AgentExecutionResult {
  const stopped = processFailure(result);
  if (stopped) return stopped;
  let envelope: Record<string, unknown>;
  try { envelope = record(JSON.parse(result.stdout)); }
  catch { return failure(result.exitCode === 0 ? 'INVALID_OUTPUT' : nativeError(result.stderr), result.durationMs); }
  if (result.exitCode !== 0 || envelope.is_error === true) {
    return failure(nativeError([envelope.error, envelope.errors, envelope.result, result.stderr]), result.durationMs);
  }
  if (envelope.type !== 'result' || envelope.subtype !== 'success' || envelope.is_error !== false
    || !Object.hasOwn(envelope, 'structured_output')) return failure('INVALID_OUTPUT', result.durationMs);
  const usage = record(envelope.usage);
  // Claude input excludes cache reads/creation. Keep this field literal; do not
  // invent a cross-provider total by adding counters with different semantics.
  return {
    status: 'ok', output: envelope.structured_output, durationMs: result.durationMs,
    usage: { ...unknownUsage, inputTokens: tokens(usage.input_tokens), outputTokens: tokens(usage.output_tokens),
      cachedInputTokens: tokens(usage.cache_read_input_tokens),
      estimatedCostUsd: typeof envelope.total_cost_usd === 'number' && Number.isFinite(envelope.total_cost_usd)
        && envelope.total_cost_usd >= 0 ? envelope.total_cost_usd : null },
    ...(typeof envelope.session_id === 'string' && envelope.session_id.length > 0 && envelope.session_id.length <= 256
      ? { providerSessionId: envelope.session_id } : {}),
  };
}
