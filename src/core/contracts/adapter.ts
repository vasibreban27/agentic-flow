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
// One approved MCP server and the only tools this call may use. `tokenEnv` names the variable that
// holds the bearer token; the value itself never enters a request, a file in the project or a prompt.
export interface McpGrant { id: string; url: string; tokenEnv: string | null; tools: string[] }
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
  mcpServers: McpGrant[];
}
export type AgentExecutionResult = z.infer<typeof executionResultSchema>;
export interface ProviderAdapter {
  readonly id: string;
  probe(): Promise<ProviderCapabilities>;
  // Why the last probe or call was refused before it started, for a person.
  problem?(): string | null;
  execute(request: AgentRequest, signal: AbortSignal): Promise<AgentExecutionResult>;
}
