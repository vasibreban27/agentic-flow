import path from 'node:path';
import { lstat, realpath } from 'node:fs/promises';

export function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
// Portable path spelling also avoids Windows device names, ADS and aliasing.
export function relativePath(input: string, allowRoot = false): string {
  if (allowRoot && input === '.') return input;
  if (!input || /[\\:\x00-\x1f<>"|?*]/.test(input) || input.startsWith('/')) {
    throw new Error(`Unsafe relative path: ${input}`);
  }
  const parts = input.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part)
    || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) {
    throw new Error(`Ambiguous relative path: ${input}`);
  }
  return input;
}
export function assertUnprotected(input: string): void {
  const parts = input.toLowerCase().split('/');
  // Nested `hooks` folders are ordinary source (React); a configured Git hooks
  // directory is refused separately, wherever it is, before any Flow commit.
  if (parts[0] === 'hooks' || parts.some(part =>
    ['.git', '.flow', '.claude', '.codex', '.aws', '.ssh', '.github', '.gitlab', '.azure', '.circleci', '.husky', '.githooks'].includes(part)
    || part.startsWith('.env') || /\.(pem|key|p12|pfx)$/.test(part)
    || /^(id_rsa|id_ed25519|credentials|secrets)(\.|$)/.test(part)
    || ['agents.md', 'claude.md', '.claude.json', '.gitignore', '.gitmodules', '.npmrc', '.mcp.json', '.gitlab-ci.yml', 'jenkinsfile'].includes(part)
    || /^(deploy|deployment)(\.|$)/.test(part))) {
    throw new Error(`Protected path: ${input}`);
  }
}
export function isWithin(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
// Reject symlinks entirely for now, even internal ones. Recheck before every use.
export async function confinedPath(root: string, input: string, allowRoot = false): Promise<string> {
  relativePath(input, allowRoot);
  const realRoot = await realpath(root);
  const target = path.resolve(realRoot, input);
  if (!isWithin(realRoot, target)) throw new Error(`Path escapes repository: ${input}`);
  let cursor = realRoot;
  for (const part of path.relative(realRoot, target).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const stat = await lstat(cursor);
      if (stat.isSymbolicLink() || !isWithin(realRoot, await realpath(cursor))) {
        throw new Error(`Symlink path is not permitted: ${input}`);
      }
    } catch (error) {
      if (isMissing(error)) break;
      throw error;
    }
  }
  return target;
}

// Compares absolute path text from the configuration by whole segments; true when they are equal.
export function containsPath(parent: string, child: string): boolean {
  const parts = (value: string) => value.split(/[\\/]+/).filter(part => part !== '');
  const inner = parts(child);
  return parts(parent).every((part, index) => part === inner[index]);
}
