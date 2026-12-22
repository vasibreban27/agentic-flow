import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli/app.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import type { Config, Plan } from '../src/core/contracts/schemas.js';
import { externalWrites, planOutputSchema, plannerGrants, taskGrants } from '../src/core/policy/mcp.js';
import { assertShortcutPlan } from '../src/core/policy/shortcuts.js';
import { validateConfig, validatePlan } from '../src/core/policy/validate.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { listTools } from '../src/infrastructure/mcp/client.js';
import { defaultConfig, fixtureRepo, samplePlan, scriptedAdapter, tempRoot } from './helpers.js';

const token = 'synthetic-mcp-token';
const closers: (() => void)[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const close of closers.splice(0)) close(); });

type Tool = { name: string; annotations?: Record<string, boolean> };
async function mcpServer(tools: Tool[], options: { events?: boolean; pageSize?: number; redirect?: string } = {}) {
  const methods: string[] = [];
  const server = createServer((request, response) => {
    if (options.redirect !== undefined) { response.writeHead(307, { location: options.redirect }); response.end(); return; }
    if (request.headers.authorization !== `Bearer ${token}`) { response.writeHead(401); response.end(); return; }
    let text = '';
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
      if (request.method === 'DELETE') { response.writeHead(200); response.end(); return; }
      const body = JSON.parse(text) as { id?: number; method: string; params: { cursor?: string } };
      methods.push(body.method);
      if (body.id === undefined) { response.writeHead(202); response.end(); return; }
      const start = Number(body.params.cursor ?? 0);
      const end = start + (options.pageSize ?? 100);
      const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18' }
        : { tools: tools.slice(start, end), ...(end < tools.length ? { nextCursor: String(end) } : {}) };
      const answer = JSON.stringify({ jsonrpc: '2.0', id: body.id, result });
      response.writeHead(200, { 'content-type': options.events ? 'text/event-stream' : 'application/json', 'mcp-session-id': 's1' });
      if (!options.events) { response.end(answer); return; }
      // The stream stays open and carries another message first, as real servers do.
      response.write(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\nevent: message\ndata: ${answer}\n\n`);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => { server.close(); server.closeAllConnections(); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, methods };
}
const tracker = { url: 'https://tracker.example.invalid/mcp', purpose: 'Issues', tokenEnv: 'TRACKER_TOKEN', readTools: ['get_issue'], writeTools: ['add_comment'] };
function withServer(change: Record<string, unknown> = {}, id = 'tracker'): Config {
  return { ...defaultConfig(), mcp: { enabledServers: [id], servers: { [id]: { ...tracker, ...change } } } } as Config;
}
function planWith(access: 'read' | 'write', server = 'tracker'): Plan {
  const plan = samplePlan();
  return { ...plan, tasks: [{ ...plan.tasks[0]!, mcp: [{ server, access, purpose: 'Read the issue' }] }] };
}

describe('MCP policy', () => {
  it.each([
    [{ url: 'http://tracker.example.invalid/mcp' }, 'https'], [{ url: 'https://user:pw@tracker.example.invalid/' }, 'https'],
    [{ url: 'https://tracker.example.invalid/?api_key=x' }, 'https'], [{ url: 'file:///etc/passwd' }, 'https'],
    [{ tokenEnv: 'PATH' }, 'reserved'], [{ tokenEnv: 'ANTHROPIC_BASE_URL' }, 'reserved'], [{ tokenEnv: 'ghp_secretvalue' }, 'tokenEnv'],
    [{ readTools: [], writeTools: [] }, 'at least one'], [{ writeTools: ['get_issue'] }, 'twice'], [{ readTools: ['*'] }, 'readTools'],
    [{ command: 'npx' }, 'command'],
  ])('refuses an unsafe server definition %j', async (change, reason) => {
    await expect(validateConfig(withServer(change), await tempRoot())).rejects.toThrow(reason);
  });
  it('refuses enabled servers without a definition and ambiguous ids', async () => {
    const root = await tempRoot();
    await expect(validateConfig({ ...defaultConfig(), mcp: { enabledServers: ['tracker'] } }, root)).rejects.toThrow('not defined');
    await expect(validateConfig(withServer({}, 'a__b'), root)).rejects.toThrow('underscores');
    await expect(validateConfig(withServer(), root)).resolves.toBeTruthy();
  });
  it('grants a task only the server, access and tools it declares', async () => {
    const root = await tempRoot();
    const config = withServer();
    await expect(validatePlan(planWith('read'), config, root)).resolves.toBeTruthy();
    await expect(validatePlan(planWith('read'), defaultConfig(), root)).rejects.toThrow('not enabled');
    await expect(validatePlan(planWith('write'), withServer({ writeTools: [] }), root)).rejects.toThrow('no write tools');
    await expect(validatePlan(planWith('read'), withServer({ readTools: [] }), root)).rejects.toThrow('no read tools');
    expect(taskGrants(config, samplePlan().tasks[0]!)).toEqual([]);
    expect(taskGrants(config, planWith('read').tasks[0]!)).toEqual([{ id: 'tracker', url: tracker.url, tokenEnv: 'TRACKER_TOKEN', tools: ['get_issue'] }]);
    expect(taskGrants(config, planWith('write').tasks[0]!)[0]!.tools).toEqual(['get_issue', 'add_comment']);
    expect(plannerGrants(config, ['tracker'])[0]!.tools).toEqual(['get_issue']);
    expect(() => plannerGrants(config, ['other'])).toThrow('not enabled');
    expect(externalWrites(planWith('read'), config)).toEqual([]);
    expect(externalWrites(planWith('write'), config)[0]).toContain('add_comment');
  });
  it('keeps shortcut plans from writing to external servers', () => {
    const config: Config = { ...withServer(), checks: { unit: { executable: 'node', args: [], cwd: '.', timeoutSeconds: 1, evidence: { type: 'exit-code' } } } };
    const withCheck = (access: 'read' | 'write') => { const plan = planWith(access); plan.tasks[0]!.checks = ['unit']; return plan; };
    expect(() => assertShortcutPlan('debug', withCheck('write'), config)).toThrow('external');
    expect(() => assertShortcutPlan('debug', withCheck('read'), config)).not.toThrow();
  });
  it('offers task.mcp to the planner only when a server is enabled, and then as a required field', () => {
    const task = (config: Config) => (planOutputSchema(config) as { properties: { tasks: { items: { properties: object; required: string[] } } } }).properties.tasks.items;
    expect(task(defaultConfig()).properties).not.toHaveProperty('mcp');
    expect(task(withServer()).required).toContain('mcp');
  });
});

describe('MCP tool listing', () => {
  it.each([false, true])('reads every page, with an event stream: %s', async events => {
    const server = await mcpServer([{ name: 'a', annotations: { readOnlyHint: true } }, { name: 'b' }, { name: 'c', annotations: { destructiveHint: true } }], { events, pageSize: 2 });
    const tools = await listTools({ url: server.url, tokenEnv: 'TRACKER_TOKEN' }, { TRACKER_TOKEN: token });
    expect(tools.map(tool => [tool.name, tool.readOnly, tool.destructive])).toEqual([['a', true, false], ['b', null, false], ['c', null, true]]);
    expect(server.methods).not.toContain('tools/call');
  });
  it('explains a missing or rejected token without repeating it and never follows a redirect', async () => {
    const server = await mcpServer([]);
    await expect(listTools({ url: server.url, tokenEnv: 'TRACKER_TOKEN' }, {})).rejects.toThrow('TRACKER_TOKEN is not set');
    const wrong = await listTools({ url: server.url, tokenEnv: 'TRACKER_TOKEN' }, { TRACKER_TOKEN: 'wrong-value' }).catch((error: Error) => error.message);
    expect(wrong).toContain('rejected the token');
    expect(wrong).not.toContain('wrong-value');
    await expect(listTools({ url: server.url, tokenEnv: null }, {})).rejects.toThrow('needs a token');
    const redirecting = await mcpServer([], { redirect: server.url });
    await expect(listTools({ url: redirecting.url, tokenEnv: 'TRACKER_TOKEN' }, { TRACKER_TOKEN: token })).rejects.toThrow('could not be reached');
    expect(server.methods).toEqual([]);
  });
});

describe('MCP through the CLI', { timeout: 120_000 }, () => {
  async function setup(tools: Tool[]) {
    const server = await mcpServer(tools);
    const root = await fixtureRepo();
    const requests: AgentRequest[] = [];
    const adapter = scriptedAdapter(request => request.role === 'planner'
      ? { output: planWith('write') } : { status: 'failed', errorCode: 'RATE_LIMIT' }, requests);
    const cli = (...args: string[]) => runCli(args, root, { adapter: () => adapter });
    await cli('init');
    await cli('configure', 'mcp', 'tracker', '--url', server.url, '--purpose', 'Issues', '--token-env', 'TRACKER_TOKEN', '--read', 'get_issue', '--write', 'add_comment');
    return { root, requests, cli, url: server.url };
  }
  const tools = [{ name: 'get_issue', annotations: { readOnlyHint: true } }, { name: 'add_comment' }, { name: 'delete_all' }];

  it('configures, checks and lists a server without storing the token', async () => {
    const h = await setup(tools);
    expect(await h.cli('mcp')).toMatchObject({ servers: [{ id: 'tracker', ready: false, reason: expect.stringContaining('TRACKER_TOKEN is not set') }] });
    vi.stubEnv('TRACKER_TOKEN', token);
    expect(await h.cli('mcp')).toMatchObject({ servers: [{ id: 'tracker', ready: true, reason: null }] });
    expect(await h.cli('mcp', h.url, '--token-env', 'TRACKER_TOKEN')).toMatchObject({ tools: [{ name: 'get_issue' }, { name: 'add_comment' }, { name: 'delete_all' }] });
    expect(JSON.stringify(await new JsonStore(h.root).read('config.json'))).not.toContain(token);
    await expect(h.cli('mcp', 'http://example.invalid/mcp')).rejects.toThrow('https');
    await expect(h.cli('configure', 'mcp', 'tracker', '--url', h.url, '--purpose', 'x', '--read', 'a')).rejects.toThrow('already exists');
  });
  it('gives the planner named read tools, shows external writes and gives the developer what the task declares', async () => {
    const h = await setup(tools);
    vi.stubEnv('TRACKER_TOKEN', token);
    const planned = await h.cli('plan', 'goal', '--id', 'demo', '--provider', 'claude', '--mcp', 'tracker');
    expect(planned).toMatchObject({ externalWrites: [expect.stringContaining('add_comment')] });
    expect(h.requests[0]!.mcpServers).toMatchObject([{ id: 'tracker', tools: ['get_issue'] }]);
    expect(await h.cli('approve', 'demo')).toMatchObject({ status: 'approved', externalWrites: [expect.stringContaining('T1')] });
    await h.cli('build', 'demo', '--provider', 'claude');
    expect(h.requests[1]!.mcpServers).toMatchObject([{ id: 'tracker', tools: ['get_issue', 'add_comment'] }]);
    expect(h.requests[1]!.prompt).toContain('# External tools');
    expect(h.requests[1]!.prompt).toContain('cannot be undone');
    expect(h.requests[1]!.prompt).not.toContain('may already have made');
    expect(JSON.stringify(h.requests)).not.toContain(token);
    // A second attempt might repeat an external change.
    await h.cli('resume', 'demo', '--provider', 'claude');
    expect(h.requests[2]!.prompt).toContain('may already have made');
  });
  it('keeps servers from a planner that was not given one', async () => {
    const h = await setup(tools);
    await h.cli('plan', 'goal', '--id', 'demo', '--provider', 'claude');
    expect(h.requests[0]!.mcpServers).toEqual([]);
    expect(h.requests[0]!.prompt).not.toContain('# External tools');
    expect(h.requests[0]!.prompt).toContain('add_comment');
  });
  it('stops before a paid call when a server is not ready or a read tool can write', async () => {
    const h = await setup([{ name: 'get_issue', annotations: { readOnlyHint: false } }, { name: 'add_comment' }]);
    await h.cli('plan', 'goal', '--id', 'demo', '--provider', 'claude');
    await h.cli('approve', 'demo');
    await expect(h.cli('build', 'demo', '--provider', 'claude')).rejects.toThrow('TRACKER_TOKEN is not set');
    vi.stubEnv('TRACKER_TOKEN', token);
    await expect(h.cli('build', 'demo', '--provider', 'claude')).rejects.toThrow('move it to writeTools');
    await expect(h.cli('plan', 'goal', '--id', 'second', '--provider', 'claude', '--mcp', 'tracker')).rejects.toThrow('move it to writeTools');
    expect(h.requests).toHaveLength(1);
    expect(await h.cli('status', 'demo')).toMatchObject({ status: 'approved' });
  });
});
