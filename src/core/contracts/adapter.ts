import type { z } from 'zod';
import type { executionResultSchema, roleSchema, tierSchema } from './schemas.js';

export interface ProviderCapabilities {
  structuredOutput: boolean;
  usageReporting: boolean;
  nativeHooks: boolean;
  readOnlyMode: boolean;
  workspaceSandbox: boolean;
  mcpConfiguration: boolean;
}
export interface AgentRequest {
  runId: string;
  taskId: string;
  role: z.infer<typeof roleSchema>;
  tier: z.infer<typeof tierSchema>;
  cwd: string;
  prompt: string;
  outputSchema: Record<string, unknown>;
  access: 'read-only' | 'workspace-write';
  timeoutMs: number;
  allowedMcpServers: string[];
}
export type AgentExecutionResult = z.infer<typeof executionResultSchema>;
export interface ProviderAdapter {
  readonly id: string;
  probe(): Promise<ProviderCapabilities>;
  execute(request: AgentRequest, signal: AbortSignal): Promise<AgentExecutionResult>;
}
