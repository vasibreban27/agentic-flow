import { describe, expect, it } from 'vitest';
import { parseClaude } from '../src/adapters/claude/parser.js';
import { parseCodex } from '../src/adapters/codex/parser.js';
import { executionResultSchema, unknownUsage } from '../src/core/contracts/schemas.js';
import { claudeFixture as claude, codexFixture as codex, processResult } from './provider-helpers.js';
const parsers = [
  { name: 'claude', parse: parseClaude, valid: JSON.stringify(claude) },
  { name: 'codex', parse: parseCodex, valid: codex },
];
describe.each(parsers)('$name defensive parsing', ({ parse, valid }) => {
  it('returns a validated neutral result and ignores stderr warnings on success', () => {
    const result = executionResultSchema.parse(parse(processResult(valid, { stderr: 'warning: login documentation updated' })));
    expect(result).toMatchObject({ status: 'ok', output: { message: 'fixture' }, durationMs: 42 });
  });
  it.each(['', '{', '[]', '{}', 'null', 'true', 'garbage'])('rejects malformed or incomplete output %s', stdout => {
    expect(parse(processResult(stdout))).toMatchObject({ status: 'failed', output: null, errorCode: 'INVALID_OUTPUT' });
  });
  it.each([
    ['not logged in', 'AUTH_REQUIRED'], ['rate_limit_exceeded', 'RATE_LIMIT'],
    ["The 'gpt-5.3-codex' model is not supported when using Codex with a ChatGPT account.", 'UNSUPPORTED_CAPABILITY'],
    ['policy denied', 'POLICY_DENIED'], ['ordinary failure', 'PROCESS_FAILED'],
  ])('normalizes nonzero errors without exposing raw output: %s', (stderr, errorCode) => {
    const result = parse(processResult('', { stderr, exitCode: 1 }));
    expect(result).toMatchObject({ status: 'failed', errorCode, output: null, usage: unknownUsage });
    expect(JSON.stringify(result)).not.toContain(stderr);
  });
  it.each([
    ['timeout', 'TIMEOUT', 'blocked'], ['cancelled', 'PROCESS_FAILED', 'cancelled'],
    ['spawn-error', 'NOT_INSTALLED', 'blocked'], ['output-limit', 'INVALID_OUTPUT', 'failed'],
    ['io-error', 'PROCESS_FAILED', 'failed'],
  ] as const)('rejects partial success after %s', (reason, errorCode, status) => {
    expect(parse(processResult(valid, { reason, cleanup: 'terminated' }))).toMatchObject({ status, errorCode, output: null });
  });
  it('blocks unverified cleanup even when valid output or cancellation is present', () => {
    for (const reason of ['exit', 'cancelled', 'timeout'] as const) {
      expect(parse(processResult(valid, { reason, cleanup: 'unverified' }))).toMatchObject({ status: 'blocked', output: null });
    }
  });
});

describe('Claude envelopes', () => {
  it('keeps literal non-cache input and separately reported cache-read usage', () => {
    expect(parseClaude(processResult(JSON.stringify(claude))).usage).toEqual({
      inputTokens: 11, outputTokens: 7, cachedInputTokens: 20, reasoningTokens: null, estimatedCostUsd: 0.001,
    });
  });
  it('preserves unknown/invalid usage as null', () => {
    for (const usage of [undefined, {}, { input_tokens: -1, output_tokens: '7', cache_read_input_tokens: 1.5 }]) {
      expect(parseClaude(processResult(JSON.stringify({ ...claude, usage, total_cost_usd: -1 }))).usage).toEqual(unknownUsage);
    }
  });
  it('does not parse prose as structured output or accept an error envelope', () => {
    for (const envelope of [
      { type: 'result', subtype: 'success', is_error: false, result: '{"message":"fixture"}' },
      { ...claude, type: 'assistant' }, { ...claude, subtype: 'error_max_turns' },
    ]) expect(parseClaude(processResult(JSON.stringify(envelope))).errorCode).toBe('INVALID_OUTPUT');
    expect(parseClaude(processResult(JSON.stringify({ ...claude, is_error: true, errors: ['rate limit exceeded'] }))))
      .toMatchObject({ status: 'failed', errorCode: 'RATE_LIMIT', output: null });
  });
});

describe('Codex event streams', () => {
  it('uses only completed-turn usage, without adding cache or reasoning subsets', () => {
    const last = codex.trim().split('\n').at(-1)!;
    const stream = codex.replace('{"type":"turn.started"}', '{"type":"turn.started","usage":{"input_tokens":999}}');
    expect(parseCodex(processResult(stream + last + '\n')).usage).toEqual({
      inputTokens: 31, outputTokens: 7, cachedInputTokens: 20, reasoningTokens: 3, estimatedCostUsd: null,
    });
  });
  it('requires a completed turn, keeps absent usage unknown, and accepts a final unterminated line', () => {
    expect(parseCodex(processResult(codex.trim())).status).toBe('ok');
    expect(parseCodex(processResult(codex.replace(/\{"type":"turn.completed".*\n/, ''))).errorCode).toBe('INVALID_OUTPUT');
    expect(parseCodex(processResult(codex.replace(/\{"type":"turn.completed".*\n/, '{"type":"turn.completed"}\n'))).usage).toEqual(unknownUsage);
  });
  it('uses the last completed agent message, ignoring intermediate tool/reasoning events', () => {
    const prefix = '{"type":"item.completed","item":{"id":"early","type":"agent_message","text":"thinking"}}\n'
      + '{"type":"item.completed","item":{"type":"command_execution","aggregated_output":"not JSON"}}\n';
    expect(parseCodex(processResult(prefix + codex)).output).toEqual({ message: 'fixture' });
  });
  it.each([
    '{"type":"turn.started"}\n',
    '{"type":"turn.completed","usage":{"input_tokens":55}}\n',
    '{"type":"item.completed","item":{"type":"agent_message","text":"{}"}}\n',
    '{"type":"thread.started","thread_id":"other"}\n', '{"type":"unknown"', '{}\n',
  ])('rejects ambiguous additional turns or malformed trailing events', suffix => {
    expect(parseCodex(processResult(codex + suffix))).toMatchObject({ status: 'failed', errorCode: 'INVALID_OUTPUT' });
  });
  it('treats native failure events as failure even with exit zero', () => {
    expect(parseCodex(processResult(codex + '{"type":"turn.failed","error":{"message":"quota exceeded"}}\n')))
      .toMatchObject({ status: 'failed', errorCode: 'RATE_LIMIT', output: null });
    expect(parseCodex(processResult('{"type":"error","message":"authentication required"}\n')).errorCode).toBe('AUTH_REQUIRED');
  });
});
