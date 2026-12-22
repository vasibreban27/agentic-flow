import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { AgentRequest, ProviderAdapter } from '../../core/contracts/adapter.js';
import { runProcess } from '../../infrastructure/process/runner.js';
import { assertRuntime, configurationExists, failure, interrupted, projectHasConfiguration, readableOutside, ReadinessFailure, requireReadyProcess, requestSupported, unavailable } from '../shared.js';
import type { RuntimeOptions } from '../shared.js';
import { parseClaude } from './parser.js';

export const claudeVersion = '2.1.332';
// Existing provider configuration that blocks a run: per account and per project.
export const claudeConfiguration = { account: 'settings.json', project: ['.claude/settings.json', '.claude/settings.local.json'] };
export function claudeArguments(request: AgentRequest, options: RuntimeOptions, readable: readonly string[] = []): string[] {
  const readOnly = request.access === 'read-only';
  const settings = {
    disableClaudeAiConnectors: true,
    // Covers the file tools in every mode and, for sandboxed Bash, the home directory and /mnt.
    permissions: { blockReadsOutsideWorkingDirectories: true, allow: readOnly ? ['Read', 'Glob', 'Grep'] : ['Bash'],
      deny: ['Agent', 'Task', 'WebFetch', 'WebSearch', 'Write', 'Edit', ...(readOnly ? ['Bash'] : ['Read', 'Glob', 'Grep'])] },
    sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
      filesystem: { denyWrite: [...(readOnly ? [request.cwd] : []), options.configDirectory, ...readable], denyRead: [options.configDirectory],
        ...(readable.length > 0 ? { allowRead: readable } : {}) },
      network: { allowedDomains: [], allowAllUnixSockets: false } },
  };
  return ['-p', '--output-format', 'json', '--no-session-persistence', '--restricted',
    '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--disable-slash-commands', '--no-chrome', '--tools', readOnly ? 'Read,Glob,Grep' : 'Bash',
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--max-turns', '8',
    '--settings', JSON.stringify(settings), '--model', options.models[request.tier],
    '--json-schema', JSON.stringify(request.outputSchema)];
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly id = 'claude';
  private readonly runner;
  constructor(private readonly options: RuntimeOptions) {
    assertRuntime(options);
    this.runner = options.runner ?? runProcess;
  }
  private context(cwd: string, signal?: AbortSignal) {
    return { executable: this.options.executable, cwd, timeoutMs: 10000, maxOutputBytes: 1048576,
      env: { HOME: this.options.home, CLAUDE_CONFIG_DIR: this.options.configDirectory,
        PATH: `${path.dirname(this.options.executable)}:/usr/bin:/bin`, LANG: 'C.UTF-8',
        DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      ...(signal ? { signal } : {}) };
  }
  private async ready(cwd: string, signal?: AbortSignal, checkProject = true) {
    if (process.platform !== 'linux') return false;
    if (await configurationExists('/etc/claude-code/managed-mcp.json')
      || await configurationExists(path.join(this.options.configDirectory, claudeConfiguration.account))
      || (checkProject && await projectHasConfiguration(cwd, claudeConfiguration.project))) return false;
    const context = this.context(cwd, signal);
    const version = await this.runner({ ...context, args: ['--version'] });
    requireReadyProcess(version);
    if (version.reason !== 'exit' || version.exitCode !== 0 || version.stdout.trim() !== `${claudeVersion} (Claude Code)`) return false;
    const sandbox = await this.runner({ ...context, executable: '/usr/bin/bwrap',
      args: ['--ro-bind', '/', '/', '--unshare-user', '--unshare-pid', '--unshare-net', '--die-with-parent', '--', '/bin/true'] });
    requireReadyProcess(sandbox);
    const socat = await this.runner({ ...context, executable: '/usr/bin/socat', args: ['-V'] });
    requireReadyProcess(socat);
    return [version, sandbox, socat].every(result => result.reason === 'exit' && result.exitCode === 0 && result.cleanup !== 'unverified');
  }
  async probe() {
    try {
      if (!await this.ready(this.options.home, undefined, false)) return { ...unavailable };
      return { structuredOutput: true, usageReporting: true, nativeHooks: false,
        readOnlyMode: true, workspaceSandbox: true, mcpConfiguration: false };
    } catch { return { ...unavailable }; }
  }
  async execute(request: AgentRequest, signal: AbortSignal) {
    if (signal.aborted) return { ...failure('PROCESS_FAILED'), status: 'cancelled' as const };
    if (!requestSupported(request, this.options)) return failure('UNSUPPORTED_CAPABILITY', 0, 'blocked');
    const deadline = AbortSignal.timeout(request.timeoutMs);
    const bounded = AbortSignal.any([signal, deadline]);
    try {
      const cwd = await realpath(request.cwd);
      const configDirectory = await realpath(this.options.configDirectory).catch(() => null);
      if (!configDirectory) return failure('AUTH_REQUIRED', 0, 'blocked');
      const runtime = { ...this.options, configDirectory };
      if (!requestSupported({ ...request, cwd }, runtime)) return failure('UNSUPPORTED_CAPABILITY', 0, 'blocked');
      if (!await this.ready(cwd, bounded)) return interrupted(signal, deadline, failure('UNSUPPORTED_CAPABILITY', 0, 'blocked'));
      if (bounded.aborted) return failure(deadline.aborted ? 'TIMEOUT' : 'PROCESS_FAILED', 0, deadline.aborted ? 'blocked' : 'cancelled');
      const readable = await readableOutside(cwd, runtime);
      const result = await this.runner({ ...this.context(cwd, bounded),
        args: claudeArguments({ ...request, cwd }, runtime, readable), stdin: request.prompt, timeoutMs: request.timeoutMs });
      return interrupted(signal, deadline, parseClaude(result));
    } catch (error) { return interrupted(signal, deadline, error instanceof ReadinessFailure ? error.result : undefined); }
  }
}
