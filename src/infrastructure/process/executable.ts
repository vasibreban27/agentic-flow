import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';

// Resolve before spawn: Windows otherwise searches the child's cwd, which may
// contain an untrusted executable named git.exe, claude.exe or codex.exe.
export async function resolveExecutable(name: string, searchPath = process.env.PATH ?? ''): Promise<string | null> {
  if (!path.isAbsolute(name) && /[/\\]/.test(name)) throw new Error('Executable must be absolute or a PATH name');
  const suffix = process.platform === 'win32' && !path.extname(name) ? '.exe' : '';
  const candidates = path.isAbsolute(name) ? [name] : searchPath.split(path.delimiter)
    .filter(directory => path.isAbsolute(directory))
    .map(directory => path.join(directory, `${name}${suffix}`));
  for (const candidate of candidates) {
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch { /* Try the next trusted PATH directory; never search cwd implicitly. */ }
  }
  return null;
}
