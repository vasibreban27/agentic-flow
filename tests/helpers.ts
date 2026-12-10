import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { runProcess } from '../src/infrastructure/process/runner.js';
import { defaultConfig } from '../src/core/contracts/schemas.js';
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
export async function fixtureRepo(): Promise<string> {
  const root = await tempRoot();
  await git(root, ['init', '--initial-branch=fixture']);
  await writeFile(path.join(root, 'README.md'), 'Disposable Flow test fixture\n');
  await git(root, ['add', 'README.md']);
  await git(root, ['-c', 'user.name=Flow Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'fixture']);
  return root;
}
