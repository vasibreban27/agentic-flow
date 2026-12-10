import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { Profile } from '../../core/contracts/schemas.js';
import { assertUnprotected, confinedPath } from '../../core/policy/paths.js';

export interface Excerpt { path: string; text: string; truncated: boolean }

export const maxExcerptBytes = 32 * 1024;

// Missing, unreadable, symlinked, binary and non-regular files are skipped, never thrown.
async function readText(root: string, file: string): Promise<Excerpt | null> {
  try {
    const target = await confinedPath(root, file);
    if (!(await lstat(target)).isFile()) return null;
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if (!(await handle.stat()).isFile()) return null;
      const buffer = Buffer.alloc(maxExcerptBytes + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const bytes = buffer.subarray(0, Math.min(bytesRead, maxExcerptBytes));
      if (bytes.includes(0)) return null;
      return { path: file, text: bytes.toString('utf8'), truncated: bytesRead > maxExcerptBytes };
    } finally { await handle.close(); }
  } catch { return null; }
}

async function readAll(root: string, paths: readonly string[], protectedPaths: 'skip' | 'allow'): Promise<Excerpt[]> {
  const found: Excerpt[] = [];
  for (const file of [...new Set(paths)]) {
    if (protectedPaths === 'skip') {
      try { assertUnprotected(file); } catch { continue; }
    }
    const excerpt = await readText(root, file);
    if (excerpt !== null) found.push(excerpt);
  }
  return found;
}

// readFirst paths come from a plan: protected ones are never sent.
export function readExcerpts(root: string, paths: readonly string[]): Promise<Excerpt[]> {
  return readAll(root, paths, 'skip');
}
// Instruction files are write-protected but are read-only context from the profile's fixed list.
export function readInstructions(root: string, profile: Profile): Promise<{ path: string; text: string }[]> {
  return readAll(root, profile.instructions, 'allow').then(list => list.map(({ path, text }) => ({ path, text })));
}
