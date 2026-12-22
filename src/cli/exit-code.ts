// 0: done. 1: an error, set by the entry point. 2: the command ran, but the plan stopped.
export function exitCodeFor(command: string | undefined, result: unknown): 0 | 2 {
  if (command !== 'build' && command !== 'verify' && command !== 'fix' && command !== 'resume') return 0;
  return typeof result === 'object' && result !== null && 'status' in result && result.status === 'blocked' ? 2 : 0;
}
