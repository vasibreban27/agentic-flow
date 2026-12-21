import { assertUnprotected } from '../../core/policy/paths.js';
import { runProcess } from '../process/runner.js';
import { changes, head } from './repository.js';

export interface ReviewDiff {
  source: 'working-tree' | 'commits';
  base: string;
  head: string;
  files: string[];
  // Changed protected paths (credentials, CI, instructions): never sent to a provider.
  excluded: string[];
  // Not part of any Git diff until they are added.
  untracked: string[];
  text: string;
  truncated: boolean;
}

async function git(root: string, args: readonly string[], maxOutputBytes = 4 * 1024 * 1024) {
  const result = await runProcess({ executable: 'git', args, cwd: root, timeoutMs: 30_000, maxOutputBytes });
  if (result.reason !== 'output-limit' && (result.reason !== 'exit' || result.exitCode !== 0)) {
    throw new Error(`git ${args[0] ?? ''} failed: ${result.stderr.trim().slice(-512) || result.reason}`);
  }
  return { text: result.stdout, truncated: result.reason === 'output-limit' };
}
function isProtected(file: string): boolean {
  try { assertUnprotected(file); return false; } catch { return true; }
}

// Without a base: tracked changes against HEAD. With a base: the commits on this
// branch since it forked from the base; uncommitted changes are left out.
export async function readReviewDiff(root: string, baseRef: string | undefined, maxBytes: number): Promise<ReviewDiff> {
  const tip = await head(root);
  let base = tip;
  if (baseRef !== undefined) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._/~^-]{0,254}$/.test(baseRef)) throw new Error('Invalid base: use a branch, tag or commit');
    const commit = (await git(root, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]).catch(() => {
      throw new Error(`Unknown base: ${baseRef}`);
    })).text.trim();
    base = (await git(root, ['merge-base', commit, tip])).text.trim();
  }
  const range = baseRef === undefined ? [tip] : [base, tip];
  const options = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames'];
  const listed = await git(root, [...options, '--name-only', '-z', ...range, '--']);
  if (listed.truncated) throw new Error('Too many changed files to review');
  const all = listed.text.split('\0').filter(Boolean);
  const excluded = all.filter(isProtected);
  const files = all.filter(file => !isProtected(file));
  const { text, truncated } = files.length === 0 ? { text: '', truncated: false }
    : await git(root, [...options, ...range, '--', '.', ...excluded.map(file => `:(exclude,top,literal)${file}`)], maxBytes);
  const tracked = new Set(all);
  return {
    source: baseRef === undefined ? 'working-tree' : 'commits', base, head: tip, files, excluded,
    untracked: baseRef === undefined ? (await changes(root)).filter(file => !tracked.has(file)) : [], text, truncated,
  };
}
