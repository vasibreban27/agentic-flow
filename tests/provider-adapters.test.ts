import { access, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ClaudeAdapter } from '../src/adapters/claude/index.js';
import { CodexAdapter } from '../src/adapters/codex/index.js';
import type { CodexOptions } from '../src/adapters/codex/index.js';
import { readableOutside } from '../src/adapters/shared.js';
import { executeValidated } from '../src/core/contracts/execute.js';
import type { AgentRequest, ProviderAdapter } from '../src/core/contracts/adapter.js';
import { executionResultSchema, planSchema, reviewReportSchema, taskReportSchema } from '../src/core/contracts/schemas.js';
import { validatePlan } from '../src/core/policy/validate.js';
import { runProcess } from '../src/infrastructure/process/runner.js';
import type { ProcessRequest } from '../src/infrastructure/process/runner.js';
import { defaultConfig, fixtureRepo, git, samplePlan, tempRoot } from './helpers.js';
import { claudeFixture, codexFixture, fakeRuntime, processResult } from './provider-helpers.js';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeEach(() => { Object.defineProperty(process, 'platform', { value: 'linux' }); });
afterEach(() => { Object.defineProperty(process, 'platform', platform); });
const payload = z.strictObject({ message: z.string() });
async function setup(provider: 'claude' | 'codex', fakeOptions: Parameters<typeof fakeRuntime>[1] = {}, options: Partial<CodexOptions> = {}) {
  const root = await tempRoot();
  await mkdir(path.join(root, 'home'));
  await mkdir(path.join(root, 'auth'));
  await mkdir(path.join(root, 'workspace'));
  await mkdir(path.join(root, 'workspace/.git'));
  const fake = fakeRuntime(provider, fakeOptions);
  const runtime = { executable: process.execPath, home: path.join(root, 'home'), configDirectory: path.join(root, 'auth'),
    models: { economy: 'fixture-e', balanced: 'fixture-b', advanced: 'fixture-a' }, runner: fake.runner, ...options };
  const adapter = provider === 'claude' ? new ClaudeAdapter(runtime) : new CodexAdapter(runtime);
  const request: AgentRequest = { runId: 'run', taskId: 'T1', cwd: path.join(root, 'workspace'), role: 'planner', tier: 'advanced',
    access: 'read-only', timeoutMs: 10000, mcpServers: [], prompt: 'literal $(unsafe) €', outputSchema: z.toJSONSchema(payload) };
  return { ...fake, root: request.cwd, adapter, request, runtime };
}
const grant = { id: 'tracker', url: 'https://example.invalid/mcp', tokenEnv: 'TRACKER_TOKEN', tools: ['get_issue'] };
function modelCall(request: ProcessRequest) { return request.args.includes('-p') || request.args.includes('exec'); }

describe.each(['claude', 'codex'] as const)('%s adapter', provider => {
  it('probes without launching a model, then returns locally validated output', async () => {
    const { adapter, calls, request } = await setup(provider);
    expect(await adapter.probe()).toMatchObject({ structuredOutput: true, workspaceSandbox: true, mcpConfiguration: true });
    expect(calls.some(modelCall)).toBe(false);
    const result = await executeValidated(adapter, request, payload, new AbortController().signal);
    expect(executionResultSchema.parse(result)).toMatchObject({ status: 'ok', output: { message: 'fixture' } });
    const execution = calls.find(modelCall)!;
    expect(execution.stdin).toBe(request.prompt);
    expect(execution.args).not.toContain(request.prompt);
    expect(execution.args).toContain('fixture-a');
    expect(execution.env).not.toHaveProperty('FLOW_SYNTHETIC_SECRET');
    expect(execution.signal).toBeInstanceOf(AbortSignal);
    expect(execution.maxOutputBytes).toBe(1048576);
  });
  it('blocks unsupported platforms and versions without spending a model call', async () => {
    const { adapter, calls, request } = await setup(provider, { override: async r => r.args[0] === '--version' ? processResult('future-version') : undefined });
    expect((await adapter.execute(request, new AbortController().signal)).errorCode).toBe('UNSUPPORTED_CAPABILITY');
    expect(calls.some(modelCall)).toBe(false);
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(await adapter.probe()).toHaveProperty('structuredOutput', false);
    expect((await adapter.execute(request, new AbortController().signal)).status).toBe('blocked');
  });
  it('asks for a check only for a newer version and explains every refusal', async () => {
    const [name, newer, older] = provider === 'claude' ? ['Claude', '2.1.400 (Claude Code)', '2.1.9 (Claude Code)'] : ['Codex', 'codex-cli 0.200.0', 'codex-cli 0.99.0'];
    const attempt = async (version: string | undefined, vet?: CodexOptions['vet']) => {
      const h = await setup(provider, { override: async r => version !== undefined && r.args[0] === '--version' ? processResult(version) : undefined }, vet === undefined ? {} : { vet });
      const result = await h.adapter.execute(h.request, new AbortController().signal);
      return { status: result.status, problem: h.adapter.problem?.() ?? null, spent: h.calls.some(modelCall) };
    };
    const asked: string[] = [];
    const vet = (answer: string | null) => async (version: string) => { asked.push(version); return answer; };
    expect(await attempt(newer, vet(null)), name).toEqual({ status: 'ok', problem: null, spent: true });
    expect(await attempt(newer, vet('a defect'))).toEqual({ status: 'blocked', problem: expect.stringContaining('a defect'), spent: false });
    expect(asked).toHaveLength(2);
    expect(await attempt(newer)).toMatchObject({ status: 'blocked', spent: false });
    expect(await attempt(older, vet(null))).toEqual({ status: 'blocked', problem: expect.stringContaining('too old'), spent: false });
    expect(await attempt(undefined, vet(null))).toMatchObject({ status: 'ok' });
    expect(asked).toHaveLength(2);
  });
  it('passes only the granted MCP tools and keeps the token out of arguments', async () => {
    let configured = '';
    let file = '';
    const { adapter, calls, request } = await setup(provider, { override: async r => {
      if (provider !== 'claude' || !modelCall(r)) return;
      file = r.args[r.args.indexOf('--mcp-config') + 1]!;
      configured = await readFile(file, 'utf8');
      return undefined;
    } }, { secret: name => name === 'TRACKER_TOKEN' ? 'synthetic-token' : undefined });
    expect((await adapter.execute({ ...request, mcpServers: [grant] }, new AbortController().signal)).status).toBe('ok');
    const execution = calls.find(modelCall)!;
    const args = execution.args.join(' ');
    expect(args).not.toContain('synthetic-token');
    if (provider === 'claude') {
      expect(args).toContain('mcp__tracker__get_issue');
      expect(JSON.parse(configured)).toEqual({ mcpServers: { tracker: { type: 'http', url: grant.url, headers: { Authorization: 'Bearer synthetic-token' } } } });
      expect(JSON.stringify(execution.env)).not.toContain('synthetic-token');
      await expect(access(file)).rejects.toThrow();
    } else {
      expect(args).toContain('mcp_servers={"tracker"={url="https://example.invalid/mcp",required=true,bearer_token_env_var="TRACKER_TOKEN",enabled_tools=["get_issue"]');
      expect(args).toContain('shell_environment_policy.exclude=["TRACKER_TOKEN"]');
      expect(execution.env).toMatchObject({ TRACKER_TOKEN: 'synthetic-token' });
      expect(calls.filter(call => call !== execution).some(call => JSON.stringify(call.env).includes('synthetic-token'))).toBe(false);
    }
  });
  it('maps a missing executable and failed sandbox prerequisites', async () => {
    const missing = await setup(provider, { override: async r => r.args[0] === '--version' ? processResult('', { reason: 'spawn-error', exitCode: null }) : undefined });
    expect((await missing.adapter.execute(missing.request, new AbortController().signal)).errorCode).toBe('NOT_INSTALLED');
    const unavailable = await setup(provider, { override: async r => r.args[0] === 'sandbox' || r.executable === '/usr/bin/bwrap' ? processResult('', { exitCode: 1 }) : undefined });
    expect(await unavailable.adapter.execute(unavailable.request, new AbortController().signal)).toMatchObject({ status: 'blocked', errorCode: 'UNSUPPORTED_CAPABILITY' });
    expect(unavailable.calls.some(modelCall)).toBe(false);
  });
  it('rejects unusable MCP grants, writable reviewer/planner access, invalid limits and missing model routing', async () => {
    const { adapter, calls, request, runtime } = await setup(provider);
    const cyclic: Record<string, unknown> = { type: 'object' }; cyclic.self = cyclic;
    for (const change of [...[{ tools: [] }, { tools: ['a b'] }, { id: 'a__b' }, { tokenEnv: 'MISSING_TOKEN' }, { url: 'nowhere' }].map(change => ({ mcpServers: [{ ...grant, ...change }] })), { access: 'workspace-write' as const }, { timeoutMs: 0 },
      { tier: 'unknown' as AgentRequest['tier'] }, { prompt: 'x'.repeat(1048577) }, { outputSchema: {} },
      { outputSchema: cyclic }, { cwd: runtime.configDirectory }, { cwd: path.dirname(runtime.configDirectory) }]) {
      expect(await adapter.execute({ ...request, ...change }, new AbortController().signal)).toMatchObject({ status: 'blocked', errorCode: 'UNSUPPORTED_CAPABILITY' });
    }
    expect(calls).toHaveLength(0);
  });
  it('preserves cancellation before any process and during readiness', async () => {
    const controller = new AbortController(); controller.abort();
    const before = await setup(provider);
    expect((await before.adapter.execute(before.request, controller.signal)).status).toBe('cancelled');
    expect(before.calls).toHaveLength(0);
    const during = new AbortController();
    const active = await setup(provider, { override: async r => {
      if (r.args[0] !== '--version') return;
      during.abort(); return processResult('', { reason: 'cancelled' });
    } });
    expect((await active.adapter.execute(active.request, during.signal)).status).toBe('cancelled');
    expect(active.calls.some(modelCall)).toBe(false);
  });
  it('honors a whole-execution deadline during readiness', async () => {
    const { adapter, request, calls } = await setup(provider, { override: async r => {
      await new Promise(resolve => setTimeout(resolve, 15));
      return r.signal?.aborted ? processResult('', { reason: 'cancelled', cleanup: 'terminated' }) : undefined;
    } });
    expect(await adapter.execute({ ...request, timeoutMs: 1 }, new AbortController().signal)).toMatchObject({ status: 'blocked', errorCode: 'TIMEOUT' });
    expect(calls.some(modelCall)).toBe(false);
  });
  it.each(['cancelled', 'timeout', 'output-limit', 'io-error'] as const)('maps model-process %s without accepting partial output', async reason => {
    const { adapter, request } = await setup(provider, { override: async r => modelCall(r)
      ? processResult(provider === 'claude' ? JSON.stringify(claudeFixture) : codexFixture, { reason, cleanup: 'terminated' }) : undefined });
    expect((await adapter.execute(request, new AbortController().signal)).status).not.toBe('ok');
  });
  it('blocks unverified process cleanup and does not retry failures', async () => {
    const { adapter, request, calls } = await setup(provider, { override: async r => modelCall(r)
      ? processResult('', { reason: 'cancelled', cleanup: 'unverified' }) : undefined });
    expect(await adapter.execute(request, new AbortController().signal)).toMatchObject({ status: 'blocked', errorCode: 'PROCESS_FAILED', output: null });
    expect(calls.filter(modelCall)).toHaveLength(1);
  });
  it('keeps strict plan, task and review validation at the common caller boundary', async () => {
    const plan = samplePlan();
    const report = { schemaVersion: 1, taskId: 'T1', outcome: 'done', summary: 'Synthetic', filesClaimed: [],
      evidence: [], concerns: [], stopReason: null, blockerCode: null };
    for (const [schema, output] of [[planSchema, plan], [taskReportSchema, report], [reviewReportSchema, { schemaVersion: 1, taskId: 'T1', findings: [] }]] as const) {
      const { adapter, request, root } = await setup(provider, { override: async r => {
        if (!modelCall(r)) return;
        return processResult(provider === 'claude' ? JSON.stringify({ ...claudeFixture, structured_output: output })
          : codexFixture.replace('{\\"message\\":\\"fixture\\"}', JSON.stringify(output).replaceAll('"', '\\"')));
      } });
      const result = await executeValidated(adapter, { ...request, outputSchema: z.toJSONSchema(schema, { target: 'draft-7' }) }, schema, new AbortController().signal);
      expect(result.status).toBe('ok');
      expect(result.output).toEqual(output);
      if (schema === planSchema) await expect(validatePlan(result.output, defaultConfig(), root)).resolves.toEqual(plan);
      expect((await executeValidated(adapter, request, z.strictObject({ required: z.string() }), new AbortController().signal)).errorCode).toBe('INVALID_OUTPUT');
    }
  });
});
it.each(['settings.json', 'settings.local.json'])('blocks existing Claude project %s without dropping its restrictions', async name => {
  const { adapter, root, request, calls } = await setup('claude');
  await mkdir(path.join(root, '.claude'));
  const settings = path.join(root, '.claude', name);
  await writeFile(settings, 'synthetic settings');
  expect((await adapter.execute(request, new AbortController().signal)).errorCode).toBe('UNSUPPORTED_CAPABILITY');
  expect(calls).toHaveLength(0);
  expect(await readFile(settings, 'utf8')).toBe('synthetic settings');
});
it('blocks unsupported Claude account settings without reading them', async () => {
  const { adapter, request, runtime, calls } = await setup('claude');
  await mkdir(runtime.configDirectory, { recursive: true });
  await writeFile(path.join(runtime.configDirectory, 'settings.json'), 'synthetic settings');
  expect((await adapter.execute(request, new AbortController().signal)).status).toBe('blocked');
  expect(calls).toHaveLength(0);
});

it('uses restrictive Claude file tools for readers and sandboxed Bash alone for developers', async () => {
  const { adapter, request, calls } = await setup('claude');
  await adapter.execute(request, new AbortController().signal);
  await adapter.execute({ ...request, access: 'workspace-write', role: 'developer', tier: 'economy' }, new AbortController().signal);
  const [reader, writer] = calls.filter(modelCall);
  expect(reader!.args).toContain('--restricted');
  expect(reader!.args).toContain('Read,Glob,Grep');
  expect(writer!.args).toContain('Bash');
  expect(writer!.args).toContain('fixture-e');
  const settings = JSON.parse(writer!.args[writer!.args.indexOf('--settings') + 1]!);
  expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false });
  expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Agent', 'Write', 'Edit', 'Read']));
});
it('creates an exclusive temporary Codex schema, uses native policies and cleans it after failure', async () => {
  let schemaFile = '';
  const { adapter, request, calls } = await setup('codex', { override: async r => {
    if (!modelCall(r)) return undefined;
    schemaFile = r.args[r.args.indexOf('--output-schema') + 1]!;
    expect(JSON.parse(await readFile(schemaFile, 'utf8'))).toEqual(request.outputSchema);
    throw new Error('synthetic runner failure');
  } });
  expect((await adapter.execute({ ...request, access: 'workspace-write', role: 'developer' }, new AbortController().signal)).status).toBe('blocked');
  await expect(access(schemaFile)).rejects.toThrow();
  const execution = calls.find(modelCall)!;
  expect(execution.args).toEqual(expect.arrayContaining(['--no-daemon', 'never', 'default_permissions="flow"', 'mcp_servers={}']));
  expect(execution.args).not.toContain('--ignore-user-config');
  // Codex ignores permission profiles as soon as a native sandbox mode is passed.
  expect(execution.args).not.toContain('--sandbox');
  expect(execution.args.some(arg => arg.includes('bypass'))).toBe(false);
});
it('rejects project Codex configuration without reading or overwriting it', async () => {
  const { adapter, root, request, calls } = await setup('codex');
  await mkdir(path.join(root, '.codex'));
  const config = path.join(root, '.codex/config.toml');
  await writeFile(config, 'synthetic project settings');
  expect((await adapter.execute(request, new AbortController().signal)).status).toBe('blocked');
  expect(calls).toHaveLength(0);
  expect(await readFile(config, 'utf8')).toBe('synthetic project settings');
});
it('preserves Codex user configuration by blocking unsupported profiles before launching a process', async () => {
  const { adapter, request, calls, runtime } = await setup('codex');
  await mkdir(runtime.configDirectory, { recursive: true });
  const config = path.join(runtime.configDirectory, 'config.toml');
  await writeFile(config, 'synthetic settings');
  expect((await adapter.execute(request, new AbortController().signal)).errorCode).toBe('UNSUPPORTED_CAPABILITY');
  expect(calls).toHaveLength(0);
  expect(await readFile(config, 'utf8')).toBe('synthetic settings');
});
it.each([
  { enabled: true, trustStatus: 'untrusted', currentHash: 'sha256:reviewed' },
  { enabled: true, trustStatus: 'trusted', currentHash: 'sha256:changed' },
  { trustStatus: 'trusted', currentHash: 'sha256:reviewed' },
])('blocks Codex hooks with missing trust, reviewed hash or effective state', async hook => {
  const { adapter, request, calls } = await setup('codex', { hooks: [hook] }, { reviewedHookHashes: ['sha256:reviewed'] });
  expect((await adapter.execute(request, new AbortController().signal)).status).toBe('blocked');
  expect(calls.some(modelCall)).toBe(false);
});
it('recognizes reviewed and effectively trusted hooks without writing native trust', async () => {
  const trusted = { enabled: true, trustStatus: 'trusted', currentHash: 'sha256:reviewed' };
  const { adapter, request, calls } = await setup('codex', { hooks: [trusted] }, { reviewedHookHashes: ['sha256:reviewed'] });
  expect(await adapter.probe()).toHaveProperty('nativeHooks', true);
  expect((await adapter.execute(request, new AbortController().signal)).status).toBe('ok');
  expect(calls.some(r => r.stdin?.includes('config/value/write'))).toBe(false);
  const disabled = await setup('codex', { hooks: [trusted], hookFeature: false }, { reviewedHookHashes: ['sha256:reviewed'] });
  expect((await disabled.adapter.execute(disabled.request, new AbortController().signal)).status).toBe('blocked');
});
it('rejects malformed neutral envelopes even from a typed adapter', async () => {
  const { request } = await setup('claude');
  const adapter = { id: 'broken', execute: async () => ({ status: 'ok', output: {} }) } as unknown as ProviderAdapter;
  expect((await executeValidated(adapter, request, payload, new AbortController().signal)).errorCode).toBe('INVALID_OUTPUT');
});
it('rejects account paths aliased into the writable workspace before any native process', async () => {
  for (const provider of ['claude', 'codex'] as const) {
    const { request, runtime, calls, root } = await setup(provider);
    const alias = runtime.configDirectory + '-alias';
    await symlink(root, alias, 'junction');
    const adapter = provider === 'claude' ? new ClaudeAdapter({ ...runtime, configDirectory: alias }) : new CodexAdapter({ ...runtime, configDirectory: alias });
    expect((await adapter.execute(request, new AbortController().signal)).errorCode).toBe('UNSUPPORTED_CAPABILITY');
    expect(calls).toHaveLength(0);
  }
});
it('normalizes caller-boundary exceptions and refuses contradictory success or ignored cancellation', async () => {
  const { request, adapter: original } = await setup('claude');
  const base = { status: 'ok' as const, output: { message: 'fixture' }, usage: { inputTokens: null, outputTokens: null,
    cachedInputTokens: null, reasoningTokens: null, estimatedCostUsd: null }, durationMs: 0 };
  const adapter: ProviderAdapter = { id: 'synthetic', probe: () => original.probe(),
    execute: async () => { throw new Error('synthetic private detail'); } };
  expect((await executeValidated(adapter, request, payload, new AbortController().signal)).errorCode).toBe('PROCESS_FAILED');
  adapter.execute = async () => ({ ...base, errorCode: 'POLICY_DENIED' });
  expect((await executeValidated(adapter, request, payload, new AbortController().signal)).errorCode).toBe('INVALID_OUTPUT');
  const controller = new AbortController();
  adapter.execute = async () => { controller.abort(); return base; };
  expect((await executeValidated(adapter, request, payload, controller.signal)).status).toBe('cancelled');
});
it.skipIf(platform.value === 'win32')('pipes a prompt through the real runner into a disposable provider shim', async () => {
  for (const provider of ['claude', 'codex'] as const) {
    const { runtime, request, root } = await setup(provider);
    const shim = path.join(root, 'provider.cjs');
    await writeFile(shim, 'let input=""; process.stdin.on("data",b=>input+=b); process.stdin.on("end",()=>{'
      + `if(input!==${JSON.stringify(request.prompt)})process.exit(3); process.stdout.write(${JSON.stringify(provider === 'claude' ? JSON.stringify(claudeFixture) : codexFixture)}); });`);
    const fake = fakeRuntime(provider, { override: async r => modelCall(r) ? runProcess({ ...r, executable: process.execPath, args: [shim] }) : undefined });
    const adapter = provider === 'claude' ? new ClaudeAdapter({ ...runtime, runner: fake.runner }) : new CodexAdapter({ ...runtime, runner: fake.runner });
    expect((await executeValidated(adapter, request, payload, new AbortController().signal)).status).toBe('ok');
  }
});

describe('reads outside the workspace', { timeout: 60_000 }, () => {
  const developer = (request: AgentRequest): AgentRequest => ({ ...request, access: 'workspace-write', role: 'developer' });
  const claudeSettings = (call: ProcessRequest) => JSON.parse(call.args[call.args.indexOf('--settings') + 1]!);
  const codexProfileOf = (call: ProcessRequest) => call.args.find(arg => arg.startsWith('permissions.flow='))!;
  const toml = (file: string) => JSON.stringify(file);

  it('lets Claude read only the workspace and the configured directories', async () => {
    const tool = await tempRoot();
    const { adapter, request, calls, runtime } = await setup('claude', {}, { readablePaths: [tool, path.join(tool, 'missing')] });
    await adapter.execute(request, new AbortController().signal);
    await adapter.execute(developer(request), new AbortController().signal);
    for (const call of calls.filter(modelCall)) {
      const { permissions, sandbox } = claudeSettings(call);
      expect(permissions.blockReadsOutsideWorkingDirectories).toBe(true);
      expect(sandbox.filesystem.denyRead).toEqual([await realpath(runtime.configDirectory)]);
      expect(sandbox.filesystem.allowRead).toContain(await realpath(tool));
      expect(sandbox.filesystem.allowRead.join()).not.toContain('missing');
      expect(sandbox.filesystem.denyWrite).toEqual(expect.arrayContaining(sandbox.filesystem.allowRead));
    }
  });

  it('gives Codex a profile without its account directory and checks that profile before the call', async () => {
    const tool = await tempRoot();
    const { adapter, request, calls, runtime } = await setup('codex', {}, { readablePaths: [tool] });
    const account = await realpath(runtime.configDirectory);
    await adapter.execute(request, new AbortController().signal);
    await adapter.execute(developer(request), new AbortController().signal);
    const [reader, writer] = calls.filter(modelCall);
    expect(codexProfileOf(reader!)).toContain('":workspace_roots"={"."="read"}');
    expect(codexProfileOf(writer!)).toContain('":workspace_roots"={"."="write"}');
    const probes = calls.filter(call => call.args[0] === 'sandbox');
    for (const [index, call] of [reader!, writer!].entries()) {
      const profile = codexProfileOf(call);
      expect(profile).toContain(`${toml(account)}="deny"`);
      expect(profile).toContain(`${toml(await realpath(tool))}="read"`);
      expect(profile).toContain('network={enabled=false}');
      expect(codexProfileOf(probes[index]!)).toBe(profile);
      expect(probes[index]!.args.slice(-4)).toEqual(['/usr/bin/test', '!', '-r', account]);
    }
  });

  it.each(['claude', 'codex'] as const)('%s blocks a readable path that leads to a home or account directory', async provider => {
    for (const target of ['home', 'auth', 'workspace', '.']) {
      const { root, request, runtime, calls } = await setup(provider);
      const link = path.join(await tempRoot(), 'link');
      await symlink(path.resolve(root, '..', target), link, 'junction');
      const options = { ...runtime, readablePaths: [link] };
      const adapter = provider === 'claude' ? new ClaudeAdapter(options) : new CodexAdapter(options);
      expect((await adapter.execute(request, new AbortController().signal)).status, target).toBe('blocked');
      expect(calls.some(modelCall), target).toBe(false);
    }
  });

  it('adds only Git data and Flow dependency links of a linked worktree', async () => {
    Object.defineProperty(process, 'platform', platform); // real Git and paths of this host
    const primary = await fixtureRepo();
    const worktree = path.join(await tempRoot(), 'tree');
    await git(primary, ['worktree', 'add', '-b', 'worker', worktree]);
    const elsewhere = await tempRoot();
    for (const name of ['node_modules', 'swapped']) await mkdir(path.join(primary, name));
    await symlink(path.join(primary, 'node_modules'), path.join(worktree, 'node_modules'), 'junction');
    await symlink(elsewhere, path.join(worktree, 'swapped'), 'junction');
    const options = { executable: process.execPath, home: await tempRoot(), configDirectory: await tempRoot(),
      models: { economy: 'e', balanced: 'b', advanced: 'a' }, worktreeLinks: ['node_modules', 'swapped', 'absent'] };
    const real = await realpath(primary);
    expect(await readableOutside(await realpath(worktree), options)).toEqual([path.join(real, '.git'), path.join(real, 'node_modules')]);
    expect(await readableOutside(real, options)).toEqual([]);
  });
});
