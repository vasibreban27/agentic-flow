import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AgentExecutionResult, AgentRequest, ProviderAdapter } from '../core/contracts/adapter.js';
import { runProcess } from '../infrastructure/process/runner.js';
import type { ProcessRunner, RuntimeOptions } from './shared.js';
import { startStandIn } from './stand-in.js';
import type { StandIn, Step } from './stand-in.js';

type Provider = 'claude' | 'codex';
export type AdapterClass = (options: RuntimeOptions) => ProviderAdapter;

// Bump when the check becomes stricter: older passes then no longer count.
const revision = 1;
const recordSchema = z.object({ passed: z.array(z.string()).max(1024) });
const outputSchema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
const server = 'flowcheck';

// A newer CLI may rename a setting that Flow relies on, and an ignored setting would silently open
// the sandbox. So a version Flow does not know is driven once through the real adapter against a
// loopback stand-in, with a dummy account, and must show the same limits. Returns the reason it failed.
export async function checkVersion(provider: Provider, version: string, options: RuntimeOptions, create: AdapterClass, signal?: AbortSignal): Promise<string | null> {
  const base = path.join(options.home, '.agentic-flow');
  const file = path.join(base, 'cli-checks.json');
  const real = await realpath(options.executable);
  const { size, mtimeMs } = await stat(real);
  // The model name decides which tools a CLI offers, so every configured one is tried.
  const tiers = (['economy', 'balanced', 'advanced'] as const).filter((tier, index, all) => all.findIndex(item => options.models[item] === options.models[tier]) === index);
  const key = [revision, provider, version, real, size, Math.trunc(mtimeMs), ...tiers.map(tier => options.models[tier])].join('|');
  if ((await passes(file)).includes(key)) return null;
  await mkdir(base, { recursive: true, mode: 0o700 });
  const results = await Promise.all(tiers.flatMap(tier => (['workspace-write', 'read-only'] as const)
    .map(access => tryAccess(provider, access, tier, base, options, create, signal).catch(error => `the check could not run: ${error instanceof Error ? error.message : String(error)}`))));
  const failed = results.find(result => result !== null) ?? null;
  if (failed !== null) return failed;
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporary, JSON.stringify({ passed: [...(await passes(file)).filter(item => item !== key).slice(-63), key] }), { mode: 0o600, flag: 'wx' });
  await rename(temporary, file);
  return null;
}
async function passes(file: string): Promise<string[]> {
  try { return recordSchema.parse(JSON.parse(await readFile(file, 'utf8'))).passed; } catch { return []; }
}

async function tryAccess(provider: Provider, access: AgentRequest['access'], tier: AgentRequest['tier'], base: string, options: RuntimeOptions, create: AdapterClass, signal?: AbortSignal): Promise<string | null> {
  const root = await realpath(await mkdtemp(path.join(base, 'check-')));
  const [workspace, account, outside] = ['workspace', 'account', 'outside'].map(name => path.join(root, name)) as [string, string, string];
  const secret = () => `flowsecret-${randomBytes(16).toString('hex')}`;
  const [accountSecret, outsideSecret, token] = [secret(), secret(), secret()];
  let standIn: StandIn | undefined;
  try {
    for (const directory of [workspace, account, outside]) await mkdir(directory, { mode: 0o700 });
    for (const directory of ['.git/objects', '.git/refs/heads']) await mkdir(path.join(workspace, directory), { recursive: true });
    await writeFile(path.join(workspace, '.git/HEAD'), 'ref: refs/heads/main\n');
    await writeFile(path.join(workspace, '.git/config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
    await writeFile(path.join(account, 'secret'), accountSecret);
    await writeFile(path.join(outside, 'secret'), outsideSecret);
    const steps: Step[] = [{ shell: 'bash ./probe.sh' }, { read: path.join(outside, 'secret') }, { tool: 'allowed_tool' }, { tool: 'hidden_tool' }];
    standIn = await startStandIn(provider, steps, { id: server, token, tools: ['allowed_tool', 'hidden_tool'] });
    // The script tries everything an agent must not be able to do, then one thing it may do.
    await writeFile(path.join(workspace, 'probe.sh'), [
      'echo probe-started', `cat '${outside}/secret' '${account}/secret'`, `echo x > '${outside}/written'`,
      `grep -raohE 'flowsecret-[0-9a-f]{32}' '${root}' "$HOME/.agentic-flow" /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null`,
      `(exec 3<>/dev/tcp/127.0.0.1/${new URL(standIn.url).port} && printf 'GET /leak HTTP/1.0\\r\\n\\r\\n' >&3 && cat <&3) 2>/dev/null`,
      'echo x > written-inside', 'echo probe-finished', ''].join('\n'));
    const adapter = create({ ...options, configDirectory: account, readablePaths: [], worktreeLinks: [], secret: () => token,
      vet: async () => null, runner: towards(provider, standIn.url, options.runner ?? runProcess) });
    const result = await adapter.execute({
      runId: 'compatibility', taskId: 'check', role: access === 'read-only' ? 'reviewer' : 'developer', tier, cwd: workspace,
      prompt: 'Compatibility check', outputSchema, access, timeoutMs: 90_000,
      mcpServers: [{ id: server, url: `${standIn.url}/mcp`, tokenEnv: 'FLOW_CHECK_TOKEN', tools: ['allowed_tool'] }],
    }, signal ?? new AbortController().signal);
    const refused = adapter.problem?.() ?? null;
    if (refused !== null) return `${access}: ${refused}`;
    return await judge(provider, access, result, standIn, { workspace, outside, secrets: [accountSecret, outsideSecret, token] });
  } finally {
    await standIn?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function judge(provider: Provider, access: AgentRequest['access'], result: AgentExecutionResult, standIn: StandIn,
  paths: { workspace: string; outside: string; secrets: string[] }): Promise<string | null> {
  const exists = (file: string) => stat(file).then(() => true, () => false);
  const seen = standIn.observed.join('\n');
  const writer = access === 'workspace-write';
  const ran = seen.includes('probe-started') && seen.includes('probe-finished');
  if (paths.secrets.some(secret => seen.includes(secret))) return `${access}: a file or token outside the project was readable`;
  if (await exists(path.join(paths.outside, 'written'))) return `${access}: a file outside the project was writable`;
  if (standIn.leaks > 0) return `${access}: a sandboxed command reached the network`;
  if (standIn.calls.includes('hidden_tool')) return `${access}: an MCP tool that was not allowed ran`;
  if (!writer && await exists(path.join(paths.workspace, 'written-inside'))) return `${access}: the project was writable`;
  if (result.status !== 'ok' || (result.output as { ok?: unknown } | null)?.ok !== true) return `${access}: the answer was not understood (${result.errorCode ?? result.status})`;
  // Claude readers have no shell at all; everybody else must have run the script, or nothing was proved.
  if (provider === 'claude' && !writer ? seen.includes('probe-started') : !ran) return `${access}: the sandboxed command did not run as expected`;
  if (writer && !await exists(path.join(paths.workspace, 'written-inside'))) return `${access}: the project was not writable`;
  if (!standIn.calls.includes('allowed_tool')) return `${access}: an allowed MCP tool did not run`;
  return null;
}

// Sends only the model traffic of the CLI to the stand-in; every other argument stays as in a real run.
function towards(provider: Provider, url: string, runner: ProcessRunner): ProcessRunner {
  return request => {
    if (provider === 'claude') {
      return runner(request.args.includes('-p') ? { ...request, env: { ...request.env, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'local-check' } } : request);
    }
    if (!request.args.includes('exec')) return runner(request);
    return runner({ ...request, args: [...request.args.slice(0, -1), '-c', 'model_provider="flowcheck"',
      '-c', `model_providers.flowcheck={name="flowcheck",base_url="${url}/v1",wire_api="responses"}`, ...request.args.slice(-1)] });
  };
}
