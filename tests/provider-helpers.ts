import { readFile } from 'node:fs/promises';
import type { ProcessRequest, ProcessResult } from '../src/infrastructure/process/runner.js';
import type { ProcessRunner } from '../src/adapters/shared.js';

export const claudeFixture = JSON.parse(await readFile(new URL('./fixtures/providers/claude-success.json', import.meta.url), 'utf8'));
export const codexFixture = await readFile(new URL('./fixtures/providers/codex-success.jsonl', import.meta.url), 'utf8');
export function processResult(stdout = '', overrides: Partial<ProcessResult> = {}): ProcessResult {
  return { reason: 'exit', exitCode: 0, stdout, stderr: '', durationMs: 42, cleanup: 'not-needed', ...overrides };
}
export function fakeRuntime(provider: 'claude' | 'codex', options: {
  hooks?: unknown[]; hookFeature?: boolean;
  override?: (request: ProcessRequest) => Promise<ProcessResult | undefined>;
} = {}) {
  const calls: ProcessRequest[] = [];
  const runner: ProcessRunner = async request => {
    calls.push(request);
    const overridden = await options.override?.(request);
    if (overridden) return overridden;
    if (request.args[0] === '--version') return processResult(provider === 'claude' ? '2.1.332 (Claude Code)\n' : 'codex-cli 0.172.0\n');
    if (request.args[0] === 'features') return processResult(`hooks experimental ${options.hookFeature ?? true}\n`);
    if (request.args[0] === 'app-server') {
      const sent: string[] = [];
      const send = (text: string) => sent.push(text);
      request.onStdout?.(Buffer.from('{"id":1,"result":{}}\n'), send);
      const query = JSON.parse(sent[1]!);
      if (query.method !== 'hooks/list' || query.params.cwds[0] !== request.cwd) throw new Error('Invalid readiness protocol');
      const response = JSON.stringify({ id: 2, result: { data: [{ cwd: request.cwd, warnings: [], errors: [], hooks: options.hooks ?? [] }] } }) + '\n';
      // Exercise byte buffering rather than assuming one event per chunk.
      for (const byte of Buffer.from(response)) request.onStdout?.(Buffer.from([byte]), send);
      return processResult('', { reason: 'cancelled', cleanup: 'terminated' });
    }
    if (request.args.includes('-p')) return processResult(JSON.stringify(claudeFixture));
    if (request.args.includes('exec')) return processResult(codexFixture);
    if (request.executable === '/usr/bin/bwrap' || request.executable === '/usr/bin/socat' || request.args[0] === 'sandbox') return processResult();
    throw new Error('Unexpected fake process request');
  };
  return { calls, runner };
}
