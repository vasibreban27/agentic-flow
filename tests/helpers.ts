import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { runProcess } from '../src/infrastructure/process/runner.js';
import type { AgentExecutionResult, AgentRequest, ProviderAdapter } from '../src/core/contracts/adapter.js';
import { defaultConfig, unknownUsage } from '../src/core/contracts/schemas.js';
import type { Plan } from '../src/core/contracts/schemas.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 });
});
export async function tempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agentic-flow-test-'));
  roots.push(root);
  return root;
}
export function samplePlan(): Plan {
  return {
    schemaVersion: 2, id: 'demo', goal: 'Demonstrate contracts', baseCommit: 'a'.repeat(40), decisions: [],
    tasks: [{ id: 'T1', title: 'Implement example', kind: 'implement', role: 'developer', dependsOn: [],
      owns: ['src/example.ts'], readFirst: [], acceptanceCriteria: ['Pass the check'],
      checks: ['human-review'], risk: 'normal', tier: 'balanced' }],
  };
}
export function twoTaskPlan(): Plan {
  const plan = samplePlan();
  const first = plan.tasks[0]!;
  return { ...plan, tasks: [first, { ...first, id: 'T2', dependsOn: ['T1'] }] };
}
export const testNow = '2026-01-01T00:00:00.000Z';
export { defaultConfig };
export async function git(root: string, args: string[]): Promise<string> {
  const result = await runProcess({ executable: 'git', args, cwd: root, timeoutMs: 10000 });
  if (result.exitCode !== 0 || result.reason !== 'exit') throw new Error(`Fixture git failed: ${result.stderr}`);
  return result.stdout.trim();
}
// Repository-local identity, signing and hooks so tests never depend on the user's Git setup.
export async function localGitConfig(root: string): Promise<void> {
  const hooks = await mkdtemp(path.join(await tempRoot(), 'hooks-'));
  await git(root, ['config', 'user.name', 'Flow Fixture']);
  await git(root, ['config', 'user.email', 'fixture@example.invalid']);
  await git(root, ['config', 'commit.gpgsign', 'false']);
  await git(root, ['config', 'core.hooksPath', hooks.replaceAll('\\', '/')]);
}
export async function fixtureRepo(): Promise<string> {
  const root = await tempRoot();
  await git(root, ['init', '--initial-branch=fixture']);
  await writeFile(path.join(root, 'README.md'), 'Disposable Flow test fixture\n');
  await git(root, ['add', 'README.md']);
  await git(root, ['-c', 'user.name=Flow Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'fixture']);
  await localGitConfig(root);
  return root;
}

// An inline adapter: records every request and answers from the script. No process, no model.
export type Reply = Partial<AgentExecutionResult>;
export function scriptedAdapter(
  respond: (request: AgentRequest, call: number) => Reply | Promise<Reply>, requests: AgentRequest[] = [],
): ProviderAdapter {
  let call = 0;
  return {
    id: 'scripted',
    async probe() {
      return {
        structuredOutput: true, usageReporting: false, nativeHooks: false,
        readOnlyMode: true, workspaceSandbox: true, mcpConfiguration: false,
      };
    },
    async execute(request): Promise<AgentExecutionResult> {
      requests.push(request);
      call += 1;
      return { status: 'ok', output: null, usage: { ...unknownUsage }, durationMs: 0, ...await respond(request, call) };
    },
  };
}
