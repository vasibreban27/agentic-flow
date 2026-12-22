import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentExecutionResult, AgentRequest, ProviderAdapter } from '../../core/contracts/adapter.js';
import { runProcess } from '../../infrastructure/process/runner.js';
import { assertRuntime, configurationExists, failure, interrupted, projectHasConfiguration, readableOutside, ReadinessFailure, requireReadyProcess, requestSupported, unavailable } from '../shared.js';
import type { RuntimeOptions } from '../shared.js';
import { parseCodex } from './parser.js';
import { inspectHooks } from './readiness.js';

export const codexVersion = '0.172.0';
export const codexConfiguration = { account: 'config.toml', project: ['.codex/config.toml'] };
export interface CodexOptions extends RuntimeOptions { reviewedHookHashes?: readonly string[] }
// Replaces the native `--sandbox` modes, which let the agent read every file the user can read,
// including the account directory. Passing `--sandbox` as well would silently disable the profile.
export function codexProfile(access: AgentRequest['access'], configDirectory: string, readable: readonly string[]): string[] {
  const rules = [[':minimal', 'read'], ...readable.map(file => [file, 'read']), [configDirectory, 'deny']]
    .map(([file, mode]) => `${JSON.stringify(file)}="${mode}"`);
  const workspace = `":workspace_roots"={"."="${access === 'read-only' ? 'read' : 'write'}"}`;
  return ['-c', `permissions.flow={filesystem={${[...rules, workspace].join(',')}},network={enabled=false}}`];
}
// Sandboxed commands start through the Codex binary itself, so its own package must stay readable.
async function installation(executable: string): Promise<string> {
  const real = await realpath(executable);
  const marker = `${path.sep}node_modules${path.sep}`;
  const at = real.lastIndexOf(marker);
  return at === -1 ? real : real.slice(0, at + marker.length - 1);
}
export function codexArguments(request: AgentRequest, options: CodexOptions, schemaFile: string, readable: readonly string[] = []): string[] {
  return ['--no-daemon', '-a', 'never', 'exec', '--ephemeral', '--json', '--color', 'never',
    '-c', 'default_permissions="flow"', ...codexProfile(request.access, options.configDirectory, readable), '-c', 'mcp_servers={}', '-c', 'web_search="disabled"',
    '-c', 'features.multi_agent=false',
    ...((options.reviewedHookHashes?.length ?? 0) > 0 ? ['-c', 'features.hooks=true'] : []),
    '--model', options.models[request.tier], '--output-schema', schemaFile, '-'];
}
export class CodexAdapter implements ProviderAdapter {
  readonly id = 'codex';
  private readonly runner;
  constructor(private readonly options: CodexOptions) {
    assertRuntime(options);
    this.runner = options.runner ?? runProcess;
  }
  private context(cwd: string, signal?: AbortSignal) {
    return { executable: this.options.executable, cwd, timeoutMs: 10000, maxOutputBytes: 1048576,
      env: { HOME: this.options.home, CODEX_HOME: this.options.configDirectory,
        PATH: `${path.dirname(this.options.executable)}:/usr/bin:/bin`, LANG: 'C.UTF-8' },
      ...(signal ? { signal } : {}) };
  }
  private async ready(cwd: string, access: AgentRequest['access'], configDirectory: string, readable: readonly string[], signal?: AbortSignal, checkProject = true) {
    if (process.platform !== 'linux' || await configurationExists(path.join(this.options.configDirectory, codexConfiguration.account))
      || (checkProject && await projectHasConfiguration(cwd, codexConfiguration.project))) return null;
    const context = this.context(cwd, signal);
    const version = await this.runner({ ...context, args: ['--version'] });
    requireReadyProcess(version);
    if (version.reason !== 'exit' || version.exitCode !== 0 || version.stdout.trim() !== `codex-cli ${codexVersion}`) return null;
    // The command succeeds only when the sandbox starts and hides the account directory.
    const sandbox = await this.runner({ ...context, args: ['sandbox', '--permission-profile', 'flow', '-C', cwd,
      ...codexProfile(access, configDirectory, readable), '--', '/usr/bin/test', '!', '-r', configDirectory] });
    requireReadyProcess(sandbox);
    if (sandbox.reason !== 'exit' || sandbox.exitCode !== 0 || sandbox.cleanup === 'unverified') return null;
    const hooks = await inspectHooks(this.runner, context, this.options.reviewedHookHashes ?? []);
    return hooks.ready ? hooks : null;
  }
  async probe() {
    try {
      const [home, configDirectory] = [await realpath(this.options.home), await realpath(this.options.configDirectory)];
      const hooks = await this.ready(home, 'read-only', configDirectory, [await installation(this.options.executable)], undefined, false);
      return hooks ? { structuredOutput: true, usageReporting: true, nativeHooks: hooks.nativeHooks,
        readOnlyMode: true, workspaceSandbox: true, mcpConfiguration: false } : { ...unavailable };
    } catch { return { ...unavailable }; }
  }
  async execute(request: AgentRequest, signal: AbortSignal) {
    if (signal.aborted) return { ...failure('PROCESS_FAILED'), status: 'cancelled' as const };
    if (!requestSupported(request, this.options)) return failure('UNSUPPORTED_CAPABILITY', 0, 'blocked');
    const deadline = AbortSignal.timeout(request.timeoutMs);
    const bounded = AbortSignal.any([signal, deadline]);
    let temporary: string | undefined;
    let outcome: AgentExecutionResult | undefined;
    try {
      const cwd = await realpath(request.cwd);
      const configDirectory = await realpath(this.options.configDirectory).catch(() => null);
      if (!configDirectory) return failure('AUTH_REQUIRED', 0, 'blocked');
      const runtime = { ...this.options, configDirectory };
      if (!requestSupported({ ...request, cwd }, runtime)) return failure('UNSUPPORTED_CAPABILITY', 0, 'blocked');
      const readable = [await installation(this.options.executable), ...await readableOutside(cwd, runtime)];
      if (!await this.ready(cwd, request.access, configDirectory, readable, bounded)) return interrupted(signal, deadline, failure('UNSUPPORTED_CAPABILITY', 0, 'blocked'));
      if (bounded.aborted) return failure(deadline.aborted ? 'TIMEOUT' : 'PROCESS_FAILED', 0, deadline.aborted ? 'blocked' : 'cancelled');
      temporary = await mkdtemp(path.join(os.tmpdir(), 'flow-codex-'));
      const schemaFile = path.join(temporary, 'schema.json');
      await writeFile(schemaFile, JSON.stringify(request.outputSchema), { mode: 0o600, flag: 'wx' });
      const result = await this.runner({ ...this.context(cwd, bounded), args: codexArguments(request, runtime, schemaFile, readable),
        stdin: request.prompt, timeoutMs: request.timeoutMs });
      outcome = interrupted(signal, deadline, parseCodex(result));
    } catch (error) { outcome = interrupted(signal, deadline, error instanceof ReadinessFailure ? error.result : undefined); }
    finally {
      if (temporary) {
        try { await rm(temporary, { recursive: true, force: true }); }
        catch { outcome = failure('PROCESS_FAILED', outcome?.durationMs ?? 0, 'blocked'); }
      }
    }
    return outcome ?? failure('PROCESS_FAILED', 0, 'blocked');
  }
}
