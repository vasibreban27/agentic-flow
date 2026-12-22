import { expect, it } from 'vitest';
import { FakeAdapter } from '../src/adapters/fake/index.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import { validatePlan } from '../src/core/policy/validate.js';
import { defaultConfig, samplePlan, tempRoot } from './helpers.js';

const request: AgentRequest = {
  runId: 'run', taskId: 'plan', role: 'planner', tier: 'balanced', cwd: '.',
  prompt: 'Demonstrate a plan', outputSchema: {}, access: 'read-only', timeoutMs: 1000, mcpServers: [],
};
it('returns scripted independent values, null usage and deterministic exhaustion', async () => {
  const adapter = new FakeAdapter([samplePlan()]);
  const signal = new AbortController().signal;
  expect(await adapter.probe()).toMatchObject({ workspaceSandbox: false, usageReporting: false });
  const result = await adapter.execute(request, signal);
  expect(result).toMatchObject({ status: 'ok', durationMs: 0, usage: { inputTokens: null } });
  await expect(validatePlan(result.output, defaultConfig(), await tempRoot())).resolves.toHaveProperty('id', 'demo');
  expect(await adapter.execute(request, signal)).toHaveProperty('errorCode', 'INVALID_OUTPUT');
});
it('does not convert malformed scripted outputs into validated success', async () => {
  const result = await new FakeAdapter([{}]).execute(request, new AbortController().signal);
  await expect(validatePlan(result.output, defaultConfig(), await tempRoot())).rejects.toThrow();
});
it('refuses writes/MCP and honors pre-cancellation without consuming a script', async () => {
  const adapter = new FakeAdapter([samplePlan()]);
  const controller = new AbortController();
  controller.abort();
  expect(await adapter.execute(request, controller.signal)).toHaveProperty('status', 'cancelled');
  expect(await adapter.execute({ ...request, access: 'workspace-write' }, new AbortController().signal)).toHaveProperty('status', 'blocked');
  expect(await adapter.execute({ ...request, mcpServers: [{ id: 'server', url: 'https://example.invalid/mcp', tokenEnv: null, tools: ['read'] }] }, new AbortController().signal)).toHaveProperty('status', 'blocked');
  expect(await adapter.execute(request, new AbortController().signal)).toHaveProperty('status', 'ok');
});
