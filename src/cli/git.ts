import { runProcess } from '../infrastructure/process/runner.js';

export async function gitOutput(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ executable: 'git', args, cwd, timeoutMs: 5000, maxOutputBytes: 16384 });
  if (result.reason !== 'exit' || result.exitCode !== 0) {
    throw new Error('Git command failed; a local repository with an initial commit is required for plans');
  }
  return result.stdout.trim();
}
export async function repositoryRoot(cwd: string): Promise<string> {
  return gitOutput(cwd, ['rev-parse', '--show-toplevel']);
}
export async function headCommit(root: string): Promise<string> {
  return gitOutput(root, ['rev-parse', '--verify', 'HEAD']);
}
