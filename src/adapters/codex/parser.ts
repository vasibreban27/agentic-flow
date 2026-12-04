import type { AgentExecutionResult } from '../../core/contracts/adapter.js';
import { unknownUsage } from '../../core/contracts/schemas.js';
import type { ProcessResult } from '../../infrastructure/process/runner.js';
import { failure, nativeError, processFailure, record, tokens } from '../shared.js';

export function parseCodex(result: ProcessResult): AgentExecutionResult {
  const stopped = processFailure(result);
  if (stopped) return stopped;
  let message: string | undefined;
  let session: string | undefined;
  let completed: Record<string, unknown> | undefined;
  let completedLine: string | undefined;
  let terminal = false;
  let started = false;
  try {
    for (const line of result.stdout.split('\n').filter(line => line.trim())) {
      const event = record(JSON.parse(line));
      if (typeof event.type !== 'string') throw new Error('Missing event type');
      if (event.type === 'error' || event.type === 'turn.failed') {
        return failure(nativeError([event.error, event.message]), result.durationMs);
      }
      if (event.type === 'turn.completed') {
        // A duplicate terminal event is harmless; a second, different turn is
        // ambiguous for this one-request contract. Never sum cumulative usage.
        if (completedLine && completedLine !== JSON.stringify(event)) throw new Error('Multiple turns');
        completedLine = JSON.stringify(event);
        completed = record(event.usage);
        terminal = true;
      } else if (event.type === 'thread.started') {
        if (session !== undefined || typeof event.thread_id !== 'string' || !event.thread_id || event.thread_id.length > 256) throw new Error('Invalid thread');
        session = event.thread_id;
      } else if (event.type === 'turn.started') {
        if (terminal || started) throw new Error('Unexpected additional turn');
        started = true;
      } else if (event.type === 'item.completed') {
        const item = record(event.item);
        if (item.type === 'agent_message') {
          if (terminal || typeof item.text !== 'string') throw new Error('Invalid final message');
          message = item.text;
        }
      }
    }
    if (result.exitCode !== 0) return failure(nativeError(result.stderr), result.durationMs);
    if (message === undefined || !completed) throw new Error('Incomplete turn');
    return {
      status: 'ok', output: JSON.parse(message) as unknown, durationMs: result.durationMs,
      usage: { ...unknownUsage, inputTokens: tokens(completed.input_tokens), outputTokens: tokens(completed.output_tokens),
        cachedInputTokens: tokens(completed.cached_input_tokens), reasoningTokens: tokens(completed.reasoning_output_tokens) },
      ...(session ? { providerSessionId: session } : {}),
    };
  } catch { return failure(result.exitCode === 0 ? 'INVALID_OUTPUT' : nativeError(result.stderr), result.durationMs); }
}
