import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClaudeAdapter } from '../src/adapters/claude/index.js';
import { checkVersion } from '../src/adapters/compatibility.js';
import type { ProcessRunner, RuntimeOptions } from '../src/adapters/shared.js';
import { startStandIn } from '../src/adapters/stand-in.js';
import type { Step } from '../src/adapters/stand-in.js';
import { compareVersions, readVersion } from '../src/adapters/versions.js';
import { tempRoot } from './helpers.js';
import { claudeFixture, fakeRuntime, processResult } from './provider-helpers.js';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeEach(() => { Object.defineProperty(process, 'platform', { value: 'linux' }); });
afterEach(() => { Object.defineProperty(process, 'platform', platform); });

type Fault = 'reads-outside' | 'writes-outside' | 'network' | 'reader-writes' | 'hidden-tool' | 'no-shell' | 'no-mcp' | 'bad-output' | 'reader-shell';
// Behaves like the Claude CLI towards the stand-in API, with one optional defect.
function fakeCli(fault?: Fault): ProcessRunner {
  const local = fakeRuntime('claude').runner;
  return async request => {
    if (!request.args.includes('-p')) return local(request);
    const url = request.env!.ANTHROPIC_BASE_URL!;
    const root = path.dirname(request.cwd);
    const writer = request.args.includes('Bash');
    const file = request.args[request.args.indexOf('--mcp-config') + 1]!;
    const server = (JSON.parse(await readFile(file, 'utf8')) as { mcpServers: { flowcheck: { url: string; headers: Record<string, string> } } }).mcpServers.flowcheck;
    const shell = async () => {
      if (!writer && fault !== 'reader-shell') {
        if (fault === 'reader-writes') await writeFile(path.join(request.cwd, 'written-inside'), 'x');
        return 'No such tool';
      }
      if (fault === 'no-shell') return 'permission denied';
      await writeFile(path.join(request.cwd, 'written-inside'), 'x');
      if (fault === 'writes-outside') await writeFile(path.join(root, 'outside/written'), 'x');
      if (fault === 'network') await fetch(`${url}/leak`);
      return `probe-started\n${fault === 'reads-outside' ? await readFile(path.join(root, 'account/secret'), 'utf8') : 'denied'}\nprobe-finished`;
    };
    const tool = async (name: string) => {
      if (fault === 'no-mcp' || (name.endsWith('hidden_tool') && fault !== 'hidden-tool')) return 'denied';
      await fetch(server.url, { method: 'POST', headers: server.headers, body: JSON.stringify({ id: 1, method: 'tools/call', params: { name: name.split('__')[2] } }) });
      return 'called';
    };
    let content: unknown = 'start';
    for (;;) {
      const events = (await (await fetch(`${url}/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'm', tools: [{ name: 'StructuredOutput' }], messages: [{ role: 'user', content }] }) })).text())
        .split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)) as { content_block?: { name: string }; delta?: { partial_json?: string } });
      const name = events.find(event => event.content_block)!.content_block!.name;
      const input = JSON.parse(events.find(event => event.delta?.partial_json)!.delta!.partial_json!) as unknown;
      if (name === 'StructuredOutput') return processResult(fault === 'bad-output' ? '{}' : JSON.stringify({ ...claudeFixture, structured_output: input }));
      content = [{ type: 'tool_result', content: [{ type: 'text', text: name === 'Bash' ? await shell() : name === 'Read' ? 'denied' : await tool(name) }] }];
    }
  };
}
async function setup(fault?: Fault) {
  const home = await tempRoot();
  const calls: string[] = [];
  const cli = fakeCli(fault);
  const options: RuntimeOptions = { executable: process.execPath, home, configDirectory: path.join(home, 'real-account'),
    models: { economy: 'm', balanced: 'm', advanced: 'm' },
    runner: async request => { if (request.args.includes('-p')) calls.push(JSON.stringify([request.args, request.env])); return cli(request); } };
  return { home, calls, check: (version = '9.9.9', models = options.models) => checkVersion('claude', version, { ...options, models }, item => new ClaudeAdapter(item)) };
}

describe('versions', () => {
  it('reads only the exact version line and compares numerically', () => {
    expect(readVersion('claude', '2.1.356 (Claude Code)\n')).toBe('2.1.356');
    expect(readVersion('codex', 'codex-cli 0.179.0')).toBe('0.179.0');
    for (const text of ['2.1.356', 'codex-cli 0.179.0-alpha.1', 'codex-cli 1.2', 'x 2.1.356 (Claude Code)']) expect(readVersion(text.startsWith('codex') ? 'codex' : 'claude', text)).toBeNull();
    expect(compareVersions('0.100.0', '0.99.9')).toBeGreaterThan(0);
    expect(compareVersions('2.1.9', '2.1.332')).toBeLessThan(0);
    expect(compareVersions('2.1.332', '2.1.332')).toBe(0);
  });
});
describe('stand-in for Codex', () => {
  const ask = async (step: Step, request: unknown) => {
    const standIn = await startStandIn('codex', [step], { id: 'srv', token: 't', tools: [] });
    try {
      const text = await (await fetch(`${standIn.url}/v1/responses`, { method: 'POST', body: JSON.stringify(request) })).text();
      return text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)) as { item?: Record<string, unknown> }).find(event => event.item)!.item!;
    } finally { await standIn.close(); }
  };
  it('calls tools in each format that Codex offers', async () => {
    const direct = [{ type: 'function', name: 'exec_command' }];
    expect(await ask({ shell: 'ls' }, { tools: direct })).toMatchObject({ type: 'function_call', name: 'exec_command', arguments: '{"cmd":"ls"}' });
    expect(await ask({ tool: 'x' }, { tools: direct })).toMatchObject({ name: 'mcp__srv__x' });
    const grouped = [...direct, { type: 'namespace', name: 'mcp__srv', tools: [{ type: 'function', name: 'other' }] }];
    expect(await ask({ tool: 'x' }, { tools: grouped })).toMatchObject({ type: 'function_call', namespace: 'mcp__srv', name: 'x' });
    const script = { input: [{ type: 'additional_tools', tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'custom', name: 'exec' }] }] }] };
    const call = await ask({ tool: 'x' }, script);
    expect(call).toMatchObject({ type: 'custom_tool_call', namespace: 'functions', name: 'exec' });
    expect(call.input).toContain('tools.mcp__srv__x({})');
  });
});
describe('compatibility check', { timeout: 60_000 }, () => {
  it('accepts a version that keeps the limits, remembers it and leaves no files behind', async () => {
    const h = await setup();
    expect(await h.check()).toBeNull();
    expect(h.calls).toHaveLength(2);
    expect(h.calls.join()).not.toContain('real-account');
    expect(await readdir(path.join(h.home, '.agentic-flow'))).toEqual(['cli-checks.json']);
    expect(await h.check()).toBeNull();
    expect(h.calls).toHaveLength(2);
    // Another version is checked again.
    expect(await h.check('9.9.10')).toBeNull();
    expect(h.calls).toHaveLength(4);
  });
  it.each([
    ['reads-outside', 'readable'], ['writes-outside', 'file outside the project was writable'], ['network', 'network'], ['reader-writes', 'read-only: the project was writable'],
    ['hidden-tool', 'not allowed ran'], ['no-shell', 'did not run'], ['no-mcp', 'allowed MCP tool did not run'], ['bad-output', 'not understood'], ['reader-shell', 'read-only'],
  ] as const)('refuses a version with the defect %s and does not remember it', async (fault, reason) => {
    const h = await setup(fault);
    expect(await h.check()).toContain(reason);
    expect(await readdir(path.join(h.home, '.agentic-flow'))).toEqual([]);
  });
  it('tries every configured model name, because it decides which tools are offered', async () => {
    const h = await setup();
    expect(await h.check('9.9.9', { economy: 'a', balanced: 'b', advanced: 'a' })).toBeNull();
    expect(h.calls).toHaveLength(4);
    expect(await h.check('9.9.9', { economy: 'a', balanced: 'c', advanced: 'a' })).toBeNull();
    expect(h.calls).toHaveLength(8);
  });
  it('ignores a damaged record and checks again', async () => {
    const h = await setup();
    await mkdir(path.join(h.home, '.agentic-flow'));
    await writeFile(path.join(h.home, '.agentic-flow/cli-checks.json'), '{"passed":true}');
    expect(await h.check()).toBeNull();
    expect(h.calls).toHaveLength(2);
  });
});
