import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { projectProfileSchema } from '../../core/contracts/schemas.js';
import type { Profile } from '../../core/contracts/schemas.js';
import { classify } from '../../core/discovery/profile.js';
import { confinedPath, relativePath } from '../../core/policy/paths.js';
import type { JsonStore } from '../filesystem/json-store.js';
import { runProcess } from '../process/runner.js';

export const maxScannedPaths = 20_000;
const maxHashedBytes = 256 * 1024;
const cacheName = 'cache/discovery.json';

async function listFiles(root: string): Promise<string[]> {
  const result = await runProcess({
    executable: 'git', args: ['ls-files', '-co', '--exclude-standard', '-z'], cwd: root,
    timeoutMs: 30_000, maxOutputBytes: 16 * 1024 * 1024, env: { GIT_LITERAL_PATHSPECS: '1' },
  });
  // An over-long listing is a truncated listing: the discarded tail may hold a partial name.
  const partial = result.reason === 'output-limit';
  if (!partial && (result.reason !== 'exit' || result.exitCode !== 0)) {
    throw new Error(`git ls-files failed (${result.reason}${result.exitCode === null ? '' : ` ${result.exitCode}`})`);
  }
  const tokens = result.stdout.split('\0');
  if (partial) tokens.pop();
  return tokens.filter(token => token !== '');
}

// What a classified file contributes to the cache key: its content hash, or a marker.
async function fingerprint(root: string, file: string): Promise<string> {
  let target: string;
  try { target = await confinedPath(root, file); } catch { return 'unsafe'; }
  try {
    const stat = await lstat(target);
    if (stat.isSymbolicLink()) return 'symlink';
    if (!stat.isFile()) return 'special';
    if (stat.size > maxHashedBytes) return 'oversized';
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const buffer = Buffer.alloc(maxHashedBytes + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > maxHashedBytes) return 'oversized';
      return `sha256:${createHash('sha256').update(buffer.subarray(0, bytesRead)).digest('hex')}`;
    } finally { await handle.close(); }
  } catch { return 'missing'; }
}

async function cached(store: JsonStore): Promise<Profile | null> {
  try {
    const parsed = projectProfileSchema.safeParse(await store.read(cacheName));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

// Lists tracked and non-ignored files through Git, so ignored trees are never walked.
// The cache under .flow/cache is disposable: a corrupt or stale one is simply rewritten.
export async function discover(root: string, store: JsonStore, limit = maxScannedPaths): Promise<Profile> {
  const listed = (await listFiles(root)).filter(file => {
    if (file === '.flow' || file.startsWith('.flow/')) return false;
    try { relativePath(file); return true; } catch { return false; }
  });
  const sorted = [...new Set(listed)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const truncated = sorted.length > limit;
  const files = truncated ? sorted.slice(0, limit) : sorted;
  const classified = classify(files);

  const important = [
    ...classified.modules.flatMap(module => module.manifests), ...classified.ci, ...classified.instructions,
  ];
  const hash = createHash('sha256');
  for (const file of [...new Set(important)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    hash.update(`${file}\0${await fingerprint(root, file)}\n`);
  }
  const key = hash.digest('hex');

  const previous = await cached(store);
  if (previous !== null && previous.key === key) return { ...previous, truncated, fileCount: files.length };
  const profile = projectProfileSchema.parse({ ...classified, key, truncated, fileCount: files.length });
  await store.write(cacheName, profile);
  return profile;
}
