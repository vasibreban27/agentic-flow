import type { AgentExecutionResult, AgentRequest, ProviderAdapter } from '../../core/contracts/adapter.js';
import { unknownUsage } from '../../core/contracts/schemas.js';

export class FakeAdapter implements ProviderAdapter {
  readonly id = 'fake';
  constructor(private readonly outputs: readonly unknown[]) {}
  private index = 0;

  async probe() {
    return {
      structuredOutput: true, usageReporting: false, nativeHooks: false,
      readOnlyMode: true, workspaceSandbox: false, mcpConfiguration: false,
    };
  }
  async execute(request: AgentRequest, signal: AbortSignal): Promise<AgentExecutionResult> {
    const base = { usage: { ...unknownUsage }, durationMs: 0 };
    if (signal.aborted) return { ...base, status: 'cancelled', output: null };
    if (request.access !== 'read-only' || request.allowedMcpServers.length > 0) {
      return { ...base, status: 'blocked', output: null, errorCode: 'UNSUPPORTED_CAPABILITY' };
    }
    if (this.index >= this.outputs.length) {
      return { ...base, status: 'failed', output: null, errorCode: 'INVALID_OUTPUT' };
    }
    return { ...base, status: 'ok', output: structuredClone(this.outputs[this.index++]) };
  }
}
