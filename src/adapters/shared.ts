import path from 'node:path';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import type { AgentExecutionResult, AgentRequest, McpGrant, ProviderCapabilities } from '../core/contracts/adapter.js';
import { unknownUsage } from '../core/contracts/schemas.js';
import type { ProcessRequest, ProcessResult } from '../infrastructure/process/runner.js';
import { compareVersions, readVersion, testedVersions } from './versions.js';

export type ProcessRunner = (request: ProcessRequest) => Promise<ProcessResult>;
export const unavailable: ProviderCapabilities = {
  structuredOutput: false, usageReporting: false, nativeHooks: false,
  readOnlyMode: false, workspaceSandbox: false, mcpConfiguration: false,
};
export interface RuntimeOptions {
  executable: string;
  home: string;
  configDirectory: string;
  models: Readonly<Record<AgentRequest['tier'], string>>;
  runner?: ProcessRunner;
  // Existing directories outside the workspace that the agent may read, never write.
  readablePaths?: readonly string[];
  // Workspace-relative dependency links that Flow created in a linked worktree.
  worktreeLinks?: readonly string[];
  // Reads one named credential at call time, e.g. from Flow's own environment.
  secret?: (name: string) => string | undefined;
  // Decides about a CLI version newer than the tested one; null accepts it, text is the reason not to.
  vet?: (version: string, signal?: AbortSignal) => Promise<string | null>;
}
// Metadata only: configuration can itself contain credentials. Do not parse it.
export async function configurationExists(file: string): Promise<boolean> {
  try { await lstat(file); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
async function linkedPrimary(root: string): Promise<string | null> {
  try {
    const pointer = path.join(root, '.git');
    if ((await stat(pointer)).size > 4096) return null;
    const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(await readFile(pointer, 'utf8'));
    if (!match) return null;
    const gitdir = await realpath(path.resolve(root, match[1]!));
    const backFile = path.join(gitdir, 'gitdir');
    if ((await stat(backFile)).size > 4096) return null;
    const backName = (await readFile(backFile, 'utf8')).trim();
    if (!backName || backName.includes('\n') || backName.includes('\r')) return null;
    const back = await realpath(path.resolve(gitdir, backName));
    const pointerReal = await realpath(pointer);
    if (process.platform === 'win32' ? back.toLowerCase() !== pointerReal.toLowerCase() : back !== pointerReal) return null;
    const commonFile = path.join(gitdir, 'commondir');
    if ((await stat(commonFile)).size > 4096) return null;
    const commonName = (await readFile(commonFile, 'utf8')).trim();
    if (!commonName || commonName.includes('\n') || commonName.includes('\r')) return null;
    const common = await realpath(path.resolve(gitdir, commonName));
    if (path.basename(common) !== '.git' || path.dirname(gitdir) !== path.join(common, 'worktrees')) return null;
    const primary = await realpath(path.dirname(common));
    if (await realpath(path.join(primary, '.git')) !== common) return null;
    return primary;
  } catch { return null; }
}
function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
// Real paths the agent may read besides its workspace and the system: the configured ones and, in a
// linked worktree, the primary repository's Git data and dependency directories. The configured
// ones were validated as text, so a symlink that leads to an account or home directory throws here.
export async function readableOutside(cwd: string, options: RuntimeOptions): Promise<string[]> {
  const home = await realpath(options.home).catch(() => options.home);
  const found = new Set<string>();
  for (const configured of options.readablePaths ?? []) {
    const real = await realpath(configured).catch(() => null);
    if (real === null) continue;
    if (inside(real, home) || inside(real, options.configDirectory) || inside(options.configDirectory, real) || inside(real, cwd)) {
      throw new Error('A readable path leads to the workspace, a home or a provider account directory');
    }
    found.add(configured).add(real);
  }
  const primary = await linkedPrimary(cwd);
  if (primary !== null) {
    found.add(path.join(primary, '.git'));
    for (const link of options.worktreeLinks ?? []) {
      const target = await realpath(path.join(cwd, link)).catch(() => null);
      if (target !== null && target === await realpath(path.join(primary, link)).catch(() => null)) found.add(target);
    }
  }
  return [...found];
}
export async function projectHasConfiguration(cwd: string, names: readonly string[]): Promise<boolean> {
  for (let directory = cwd; ; directory = path.dirname(directory)) {
    for (const name of names) if (await configurationExists(path.join(directory, name))) return true;
    try {
      const git = await lstat(path.join(directory, '.git'));
      if (git.isDirectory()) return false;
      if (!git.isFile()) return true;
      const primary = await linkedPrimary(directory);
      if (primary === null) return true; // submodule or unknown Git indirection
      return (await Promise.all(names.map(name => configurationExists(path.join(primary, name))))).some(Boolean);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true; }
    if (path.dirname(directory) === directory) return false;
  }
}
export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
export function tokens(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function failure(errorCode: NonNullable<AgentExecutionResult['errorCode']>, durationMs = 0,
  status: AgentExecutionResult['status'] = 'failed'): AgentExecutionResult {
  return { status, errorCode, output: null, usage: { ...unknownUsage }, durationMs };
}
export function nativeError(value: unknown): NonNullable<AgentExecutionResult['errorCode']> {
  // Only provider error fields/nonzero stderr are classified; never inspect a successful answer.
  const text = JSON.stringify(value) ?? '';
  if (/rate.?limit|quota|usage.?limit|too many requests|\b429\b/i.test(text)) return 'RATE_LIMIT';
  if (/unauthenticated|authentication|auth_required|not logged in|please log ?in|invalid.?api.?key|\b401\b/i.test(text)) return 'AUTH_REQUIRED';
  if (/model.*not supported|model_not_found|not in accessible catalog/i.test(text)) return 'UNSUPPORTED_CAPABILITY';
  if (/permission.?denied|policy.?denied|sandbox|hook.*den/i.test(text)) return 'POLICY_DENIED';
  return 'PROCESS_FAILED';
}
export function processFailure(result: ProcessResult): AgentExecutionResult | null {
  if (result.cleanup === 'unverified') return failure('PROCESS_FAILED', result.durationMs, 'blocked');
  if (result.reason === 'cancelled') return { ...failure('PROCESS_FAILED', result.durationMs), status: 'cancelled' };
  if (result.reason === 'timeout') return failure('TIMEOUT', result.durationMs, 'blocked');
  if (result.reason === 'spawn-error') return failure('NOT_INSTALLED', result.durationMs, 'blocked');
  if (result.reason === 'output-limit') return failure('INVALID_OUTPUT', result.durationMs);
  if (result.reason !== 'exit') return failure('PROCESS_FAILED', result.durationMs);
  if (Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > 1048576) return failure('INVALID_OUTPUT', result.durationMs);
  return null;
}
export class ReadinessFailure extends Error {
  constructor(readonly result: AgentExecutionResult) { super('Native readiness failed'); }
}
export function requireReadyProcess(result: ProcessResult): void {
  const stopped = processFailure(result);
  if (stopped) throw new ReadinessFailure(stopped);
  if (result.exitCode !== 0) throw new ReadinessFailure(failure('UNSUPPORTED_CAPABILITY', result.durationMs, 'blocked'));
}
export function interrupted(signal: AbortSignal, deadline: AbortSignal, result?: AgentExecutionResult): AgentExecutionResult {
  if (result?.status === 'blocked' && result.errorCode === 'PROCESS_FAILED') return result;
  if (deadline.aborted) return failure('TIMEOUT', result?.durationMs ?? 0, 'blocked');
  if (signal.aborted) return { ...failure('PROCESS_FAILED', result?.durationMs ?? 0), status: 'cancelled' };
  return result ?? failure('PROCESS_FAILED', 0, 'blocked');
}
// The caller validated the configuration; this repeats what the native arguments rely on.
function supportedGrant(grant: McpGrant, options: RuntimeOptions): boolean {
  const token = grant.tokenEnv === null ? null : options.secret?.(grant.tokenEnv);
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(grant.id) && !grant.id.includes('__') && URL.canParse(grant.url)
    && grant.tools.length > 0 && grant.tools.every(tool => /^[A-Za-z0-9_-]{1,128}$/.test(tool))
    && (token === null || (typeof token === 'string' && /^[\x21-\x7e]{1,8192}$/.test(token)));
}
// Null when this version may run, otherwise the reason for a person.
export async function versionProblem(provider: 'claude' | 'codex', output: string, options: RuntimeOptions, signal?: AbortSignal): Promise<string | null> {
  const tested = testedVersions[provider];
  const found = readVersion(provider, output);
  if (found === null) return `The version was not recognized; Flow needs ${tested} or later`;
  const difference = compareVersions(found, tested);
  if (difference < 0) return `Version ${found} is too old; Flow needs ${tested} or later`;
  if (difference === 0) return null;
  const reason = options.vet === undefined ? 'no compatibility check is available' : await options.vet(found, signal);
  return reason === null ? null : `Version ${found} did not pass the compatibility check (${reason}); use ${tested}`;
}
export function requestSupported(request: AgentRequest, options: RuntimeOptions): boolean {
  try {
    return path.isAbsolute(request.cwd) && Number.isSafeInteger(request.timeoutMs) && request.timeoutMs > 0
      && !inside(request.cwd, options.configDirectory) && !inside(options.configDirectory, request.cwd)
      && request.timeoutMs <= 86400000 && request.mcpServers.every(grant => supportedGrant(grant, options))
      && (request.access === 'read-only' || (request.access === 'workspace-write' && request.role === 'developer'))
      && typeof options.models[request.tier] === 'string' && options.models[request.tier].length > 0
      && options.models[request.tier].length <= 256
      && !options.models[request.tier].startsWith('-') && !options.models[request.tier].includes('\0')
      && Buffer.byteLength(request.prompt) <= 1048576 && !request.prompt.includes('\0')
      && record(request.outputSchema).type === 'object' && Buffer.byteLength(JSON.stringify(request.outputSchema)) <= 65536;
  } catch { return false; }
}
export function assertRuntime(options: RuntimeOptions): void {
  if (![options.executable, options.home, options.configDirectory].every(value => path.isAbsolute(value) && !value.includes('\0'))
    || /\.(cmd|bat|ps1)$/i.test(options.executable)) throw new Error('Runtime paths must be absolute native paths');
}
