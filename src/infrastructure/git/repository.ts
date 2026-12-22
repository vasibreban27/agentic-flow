import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readlink, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commitSchema, idSchema } from '../../core/contracts/schemas.js';
import { confinedPath, isMissing, isWithin } from '../../core/policy/paths.js';
import { runProcess } from '../process/runner.js';

const literal = { GIT_LITERAL_PATHSPECS: '1' } as const;

async function git(
  root: string, args: readonly string[],
  options: { env?: Record<string, string>; timeoutMs?: number; maxOutputBytes?: number } = {},
): Promise<string> {
  const result = await runProcess({
    executable: 'git', args, cwd: root, timeoutMs: options.timeoutMs ?? 30_000,
    maxOutputBytes: options.maxOutputBytes ?? 4 * 1024 * 1024, env: options.env ?? {},
  });
  if (result.reason !== 'exit' || result.exitCode !== 0) {
    const detail = result.stderr.trim().slice(-1024);
    throw new Error(`git ${args[0] ?? ''} failed (${result.reason}${result.exitCode === null ? '' : ` ${result.exitCode}`})${detail ? `: ${detail}` : ''}`);
  }
  return result.stdout;
}

export async function head(root: string): Promise<string> {
  return commitSchema.parse((await git(root, ['rev-parse', '--verify', 'HEAD'])).trim());
}

// Detached HEAD yields null.
export async function branch(root: string): Promise<string | null> {
  const result = await runProcess({
    executable: 'git', args: ['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd: root, timeoutMs: 10_000,
    maxOutputBytes: 65536,
  });
  if (result.reason !== 'exit') throw new Error(`git symbolic-ref failed (${result.reason})`);
  if (result.exitCode !== 0) return null;
  const name = result.stdout.trim();
  return name === '' ? null : name;
}

// Modified, staged, deleted and untracked files; both sides of a rename or copy.
export async function changes(root: string): Promise<string[]> {
  const output = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { env: literal });
  const tokens = output.split('\0');
  const found = new Set<string>();
  for (let index = 0; index < tokens.length; index += 1) {
    const entry = tokens[index] ?? '';
    if (entry === '') continue;
    const code = entry.slice(0, 2);
    const file = entry.slice(3);
    if (file !== '') found.add(file);
    if (/[RC]/.test(code)) {
      index += 1;
      const origin = tokens[index] ?? '';
      if (origin !== '') found.add(origin);
    }
  }
  return [...found].sort();
}

// Identifies the exact uncommitted content: paths, kinds and bytes. Any later edit changes it.
export async function changesFingerprint(root: string): Promise<string> {
  const total = createHash('sha256');
  for (const file of await changes(root)) {
    const target = path.join(root, file);
    let entry = 'missing';
    try {
      const stat = await lstat(target);
      if (stat.isSymbolicLink()) entry = `link ${await readlink(target)}`;
      else if (stat.isFile()) {
        const content = createHash('sha256');
        for await (const chunk of createReadStream(target)) content.update(chunk as Buffer);
        entry = `file ${stat.mode & 0o111} ${content.digest('hex')}`;
      } else entry = 'other';
    } catch (error) { if (!isMissing(error)) throw error; }
    total.update(JSON.stringify([file, entry]));
  }
  return total.digest('hex');
}

// Unified diff between two commits, bounded: `truncated` is true when the output hit maxBytes.
export async function diff(root: string, base: string, tip: string, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const range = [commitSchema.parse(base), commitSchema.parse(tip)];
  const result = await runProcess({
    executable: 'git', args: ['diff', '--no-color', '--no-ext-diff', '--no-textconv', ...range, '--'], cwd: root,
    timeoutMs: 30_000, maxOutputBytes: maxBytes, env: literal,
  });
  if (result.reason === 'output-limit') return { text: result.stdout, truncated: true };
  if (result.reason !== 'exit' || result.exitCode !== 0) {
    const detail = result.stderr.trim().slice(-1024);
    throw new Error(`git diff failed (${result.reason}${result.exitCode === null ? '' : ` ${result.exitCode}`})${detail ? `: ${detail}` : ''}`);
  }
  return { text: result.stdout, truncated: false };
}

// --no-renames makes both sides of a rename visible as delete/add paths.
export async function changedPaths(root: string, base: string, tip: string): Promise<string[]> {
  const output = await git(root, ['diff', '--name-only', '-z', '--no-renames',
    commitSchema.parse(base), commitSchema.parse(tip), '--'], { env: literal });
  return output.split('\0').filter(Boolean).sort();
}

export async function commit(root: string, paths: readonly string[], message: string): Promise<string> {
  if (paths.length === 0) throw new Error('Nothing to commit');
  await git(root, ['add', '-A', '--', ...paths], { env: literal });
  // No --no-verify: repository hooks and signing configuration apply.
  await git(root, ['commit', '-m', message], { env: { ...literal, HOME: os.homedir() } });
  return head(root);
}

// Same environment and strictness as `commit`, so a missing identity is found before a paid call.
export async function assertIdentity(root: string): Promise<void> {
  for (const ident of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    const result = await runProcess({
      executable: 'git', args: ['var', ident], cwd: root, timeoutMs: 10_000, maxOutputBytes: 65536,
      env: { HOME: os.homedir() },
    });
    if (result.reason !== 'exit') throw new Error(`git var failed (${result.reason})`);
    if (result.exitCode !== 0) {
      throw new Error('Git has no usable commit identity here; set user.name and user.email with git config. No task was started');
    }
  }
}

// A changed file Flow may stage: inside the checkout, no symlinks, and not in the
// effective Git hooks directory, whose files `git commit` would execute.
export async function isCommittable(root: string, file: string): Promise<boolean> {
  try {
    const target = await confinedPath(root, file);
    const configured = (await git(root, ['rev-parse', '--git-path', 'hooks'], { env: { HOME: os.homedir() } })).replace(/\r?\n$/, '');
    const hooks = path.resolve(await realpath(root), configured);
    return !isWithin(await realpath(hooks).catch(() => hooks), target);
  } catch { return false; }
}

export interface Observation {
  head: string;
  parent: string | null;
  trailer: { planId: string; taskId: string } | null;
}

export async function observe(root: string): Promise<Observation> {
  const output = await git(root, ['show', '-s', '--format=%H%x00%P%x00%B', 'HEAD'], { maxOutputBytes: 262144 });
  const [rawHead = '', rawParents = '', ...body] = output.split('\0');
  const parents = rawParents.trim() === '' ? [] : rawParents.trim().split(/\s+/);
  let planId: string | undefined;
  let taskId: string | undefined;
  for (const line of body.join('\0').split('\n')) {
    const text = line.replace(/\r$/, '');
    const plan = /^Flow-Plan: (\S+)$/.exec(text)?.[1];
    const task = /^Flow-Task: (\S+)$/.exec(text)?.[1];
    if (plan !== undefined && planId === undefined && idSchema.safeParse(plan).success) planId = plan;
    if (task !== undefined && taskId === undefined && idSchema.safeParse(task).success) taskId = task;
  }
  return {
    head: commitSchema.parse(rawHead.trim()),
    parent: parents.length === 1 ? commitSchema.parse(parents[0]) : null,
    trailer: planId !== undefined && taskId !== undefined ? { planId, taskId } : null,
  };
}
