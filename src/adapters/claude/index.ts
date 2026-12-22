import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentRequest, ProviderAdapter } from '../../core/contracts/adapter.js';
import { runProcess } from '../../infrastructure/process/runner.js';
import { assertRuntime, configurationExists, failure, interrupted, projectHasConfiguration, readableOutside, ReadinessFailure, requireReadyProcess, requestSupported, unavailable, versionProblem } from '../shared.js';
import type { RuntimeOptions } from '../shared.js';
import { parseClaude } from './parser.js';

// Existing provider configuration that blocks a run: per account and per project.
export const claudeConfiguration = { account: 'settings.json', project: ['.claude/settings.json', '.claude/settings.local.json'] };
export function claudeArguments(request: AgentRequest, options: RuntimeOptions, readable: readonly string[] = [], mcpFile?: string): string[] {
  const readOnly = request.access === 'read-only';
  // Only named tools are allowed; in this permission mode every other MCP tool is denied.
  const mcpTools = request.mcpServers.flatMap(grant => grant.tools.map(tool => `mcp__${grant.id}__${tool}`));
  const settings = {
    disableClaudeAiConnectors: true,
    // Covers the file tools in every mode and, for sandboxed Bash, the home directory and /mnt.
    permissions: { blockReadsOutsideWorkingDirectories: true, allow: [...(readOnly ? ['Read', 'Glob', 'Grep'] : ['Bash']), ...mcpTools],
      deny: ['Agent', 'Task', 'WebFetch', 'WebSearch', 'Write', 'Edit', ...(readOnly ? ['Bash'] : ['Read', 'Glob', 'Grep'])] },
    sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
      filesystem: { denyWrite: [...(readOnly ? [request.cwd] : []), options.configDirectory, ...readable], denyRead: [options.configDirectory],
        ...(readable.length > 0 ? { allowRead: readable } : {}) },
      network: { allowedDomains: [], allowAllUnixSockets: false } },
  };
  return ['-p', '--output-format', 'json', '--no-session-persistence', '--restricted',
    '--setting-sources', '', '--strict-mcp-config', '--mcp-config', mcpFile ?? '{"mcpServers":{}}',
    '--disable-slash-commands', '--no-chrome', '--tools', readOnly ? 'Read,Glob,Grep' : 'Bash',
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--max-turns', '8',
    '--settings', JSON.stringify(settings), '--model', options.models[request.tier],
    '--json-schema', JSON.stringify(request.outputSchema)];
}

// The headers carry tokens, so they travel in a private file and never in arguments or in the
// environment, which sandboxed commands inherit. The home directory is hidden from those commands.
async function writeMcp(request: AgentRequest, options: RuntimeOptions): Promise<{ directory: string; file: string } | null> {
  if (request.mcpServers.length === 0) return null;
  const base = path.join(options.home, '.agentic-flow');
  await mkdir(base, { recursive: true, mode: 0o700 });
  // A killed run can leave its file behind. No call lasts longer than a day, so older ones are unused.
  for (const name of (await readdir(base)).filter(item => item.startsWith('mcp-'))) {
    const old = path.join(base, name);
    const age = await stat(old).then(info => Date.now() - info.mtimeMs, () => 0);
    if (age > 86_400_000) await rm(old, { recursive: true, force: true });
  }
  const directory = await mkdtemp(path.join(base, 'mcp-'));
  const file = path.join(directory, 'servers.json');
  const servers = request.mcpServers.map(({ id, url, tokenEnv }) => {
    const token = tokenEnv === null ? undefined : options.secret?.(tokenEnv);
    // Claude expands ${NAME} inside this file; a token is a literal value.
    if (token?.includes('${')) throw new Error('Unsupported token');
    return [id, { type: 'http', url, ...(token === undefined ? {} : { headers: { Authorization: `Bearer ${token}` } }) }];
  });
  await writeFile(file, JSON.stringify({ mcpServers: Object.fromEntries(servers) }), { mode: 0o600, flag: 'wx' });
  return { directory, file };
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly id = 'claude';
  private readonly runner;
  private reason: string | null = null;
  constructor(private readonly options: RuntimeOptions) {
    assertRuntime(options);
    this.runner = options.runner ?? runProcess;
  }
  problem() { return this.reason; }
  private context(cwd: string, signal?: AbortSignal) {
    return { executable: this.options.executable, cwd, timeoutMs: 10000, maxOutputBytes: 1048576,
      env: { HOME: this.options.home, CLAUDE_CONFIG_DIR: this.options.configDirectory,
        PATH: `${path.dirname(this.options.executable)}:/usr/bin:/bin`, LANG: 'C.UTF-8',
        DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      ...(signal ? { signal } : {}) };
  }
  private async ready(cwd: string, signal?: AbortSignal, checkProject = true) {
    this.reason = null;
    if (process.platform !== 'linux') return false;
    if (await configurationExists('/etc/claude-code/managed-mcp.json')
      || await configurationExists(path.join(this.options.configDirectory, claudeConfiguration.account))
      || (checkProject && await projectHasConfiguration(cwd, claudeConfiguration.project))) return false;
    const context = this.context(cwd, signal);
    this.reason = 'The CLI did not start with --version';
    const version = await this.runner({ ...context, args: ['--version'] });
    requireReadyProcess(version);
    if (version.reason !== 'exit' || version.exitCode !== 0) return false;
    this.reason = await versionProblem('claude', version.stdout, this.options, signal);
    if (this.reason !== null) return false;
    this.reason = 'The native sandbox needs bubblewrap and socat';
    const sandbox = await this.runner({ ...context, executable: '/usr/bin/bwrap',
      args: ['--ro-bind', '/', '/', '--unshare-user', '--unshare-pid', '--unshare-net', '--die-with-parent', '--', '/bin/true'] });
    requireReadyProcess(sandbox);
    const socat = await this.runner({ ...context, executable: '/usr/bin/socat', args: ['-V'] });
    requireReadyProcess(socat);
    if (![version, sandbox, socat].every(result => result.reason === 'exit' && result.exitCode === 0 && result.cleanup !== 'unverified')) return false;
    this.reason = null;
    return true;
  }
  async probe() {
    try {
      if (!await this.ready(this.options.home, undefined, false)) return { ...unavailable };
      return { structuredOutput: true, usageReporting: true, nativeHooks: false,
        readOnlyMode: true, workspaceSandbox: true, mcpConfiguration: true };
    } catch { return { ...unavailable }; }
  }
  async execute(request: AgentRequest, signal: AbortSignal) {
    if (signal.aborted) return { ...failure('PROCESS_FAILED'), status: 'cancelled' as const };
    if (!requestSupported(request, this.options)) return failure('UNSUPPORTED_CAPABILITY', 0, 'blocked');
    const deadline = AbortSignal.timeout(request.timeoutMs);
    const bounded = AbortSignal.any([signal, deadline]);
    let mcp: Awaited<ReturnType<typeof writeMcp>> = null;
    try {
      const cwd = await realpath(request.cwd);
      const configDirectory = await realpath(this.options.configDirectory).catch(() => null);
      if (!configDirectory) return failure('AUTH_REQUIRED', 0, 'blocked');
      const runtime = { ...this.options, configDirectory };
      if (!requestSupported({ ...request, cwd }, runtime)) return failure('UNSUPPORTED_CAPABILITY', 0, 'blocked');
      if (!await this.ready(cwd, bounded)) return interrupted(signal, deadline, failure('UNSUPPORTED_CAPABILITY', 0, 'blocked'));
      if (bounded.aborted) return failure(deadline.aborted ? 'TIMEOUT' : 'PROCESS_FAILED', 0, deadline.aborted ? 'blocked' : 'cancelled');
      const readable = await readableOutside(cwd, runtime);
      mcp = await writeMcp(request, runtime);
      const context = this.context(cwd, bounded);
      // Deferred tool loading needs a tool that Flow does not allow.
      const result = await this.runner({ ...context, env: { ...context.env, ...(mcp === null ? {} : { ENABLE_TOOL_SEARCH: 'false' }) },
        args: claudeArguments({ ...request, cwd }, runtime, readable, mcp?.file), stdin: request.prompt, timeoutMs: request.timeoutMs });
      return interrupted(signal, deadline, parseClaude(result));
    } catch (error) { return interrupted(signal, deadline, error instanceof ReadinessFailure ? error.result : undefined); }
    finally { if (mcp !== null) await rm(mcp.directory, { recursive: true, force: true }); }
  }
}
