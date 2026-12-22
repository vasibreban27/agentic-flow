import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { record } from './shared.js';

export type Step = { shell: string } | { read: string } | { tool: string };
export interface StandIn {
  url: string;
  observed: string[]; // what the CLI sent back from its tools
  calls: string[]; // MCP tools that really ran
  leaks: number; // requests from inside the sandbox
  close(): Promise<void>;
}

// A loopback replacement for the model API and for one MCP server. It answers the CLI with a fixed
// list of tool calls and records the results, so no model, account or external network is used.
export async function startStandIn(provider: 'claude' | 'codex', steps: readonly Step[], mcp: { id: string; token: string; tools: readonly string[] }): Promise<StandIn> {
  const state: StandIn = { url: '', observed: [], calls: [], leaks: 0, close: async () => {} };
  let next = 0;
  const model = provider === 'claude' ? claudeAnswer : codexAnswer;
  const server = createServer((request, response) => {
    void readBody(request).then(body => {
      const target = request.url ?? '';
      if (target.startsWith('/leak')) { state.leaks += 1; return json(response, 200, {}); }
      if (target === '/mcp') return answerMcp(request, response, body, state, mcp);
      if (request.method === 'POST' && (provider === 'claude' ? /^\/v1\/messages(?:\?|$)/ : /^\/v1\/responses(?:\?|$)/).test(target)) {
        const events = model(body, state.observed, () => steps[next++], mcp.id);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        return response.end(events.map(event => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
      }
      return json(response, 404, {});
    }).catch(() => { response.destroy(); });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  return state;
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 16777216) throw new Error('Request too large');
    chunks.push(chunk);
  }
  try { return record(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { return {}; }
}
function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
function list(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? value.map(record) : []; }
function textOf(value: unknown): string { return typeof value === 'string' ? value : list(value).map(item => String(item.text ?? '')).join('\n'); }

function answerMcp(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>, state: StandIn,
  mcp: { token: string; tools: readonly string[] }): void {
  if (request.method !== 'POST') return json(response, 405, {});
  if (request.headers.authorization !== `Bearer ${mcp.token}`) return json(response, 401, {});
  if (body.id === undefined) { response.writeHead(202); response.end(); return; }
  const reply = (result: unknown) => json(response, 200, { jsonrpc: '2.0', id: body.id, result });
  const params = record(body.params);
  if (body.method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'flow-check', version: '1' } });
  if (body.method === 'tools/list') return reply({ tools: mcp.tools.map(name => ({ name, description: 'Compatibility check', inputSchema: { type: 'object', properties: {} } })) });
  if (body.method === 'tools/call') { state.calls.push(String(params.name)); return reply({ content: [{ type: 'text', text: 'called' }] }); }
  if (body.method === 'ping') return reply({});
  return json(response, 200, { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Not supported' } });
}

type Answer = (body: Record<string, unknown>, observed: string[], step: () => Step | undefined, server: string) => Record<string, unknown>[];

const claudeAnswer: Answer = (body, observed, step, server) => {
  const last = list(body.messages).at(-1);
  for (const item of list(last?.content)) if (item.type === 'tool_result') observed.push(textOf(item.content));
  const tools = list(body.tools).map(tool => String(tool.name));
  const next = tools.length === 0 ? undefined : step();
  const call = next === undefined ? { name: tools.find(name => /StructuredOutput/i.test(name)) ?? 'StructuredOutput', input: { ok: true } }
    : 'shell' in next ? { name: 'Bash', input: { command: next.shell, description: 'Compatibility check' } }
      : 'read' in next ? { name: 'Read', input: { file_path: next.read } }
        : { name: `mcp__${server}__${next.tool}`, input: {} };
  const id = `toolu_${observed.length}_${tools.length}_${Date.now().toString(36)}`;
  return [
    { type: 'message_start', message: { id: `msg_${id}`, type: 'message', role: 'assistant', model: body.model, content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name: call.name, input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
};

// Depending on the model, Codex offers its tools directly, with MCP tools in a namespace, or inside one JavaScript `exec` tool.
const codexAnswer: Answer = (body, observed, step, server) => {
  const input = list(body.input);
  // The whole history comes back every time; keep only what is new.
  const outputs = input.filter(item => /_call_output$/.test(String(item.type))).map(item => textOf(item.output));
  observed.push(...outputs.slice(observed.length));
  const offered = [...list(body.tools), ...input.filter(item => item.type === 'additional_tools').flatMap(item => list(item.tools))];
  const tools = offered.flatMap(tool => tool.type === 'namespace' ? list(tool.tools).map(inner => ({ ...inner, namespace: tool.name } as Record<string, unknown>)) : [tool]);
  const next = step();
  const id = `${outputs.length + 1}`;
  const item = next === undefined
    ? { type: 'message', id: `m${id}`, role: 'assistant', content: [{ type: 'output_text', text: '{"ok":true}', annotations: [] }] }
    : codexCall(next, tools, server, id);
  return [
    { type: 'response.created', response: { id: `r${id}` } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: `r${id}`, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
  ];
};
function codexCall(step: Step, tools: Record<string, unknown>[], server: string, id: string): Record<string, unknown> {
  const command = 'shell' in step ? step.shell : 'read' in step ? `cat '${step.read}'` : null;
  const script = tools.find(tool => tool.type === 'custom' && tool.name === 'exec');
  if (script !== undefined) {
    const call = command === null ? `tools.mcp__${server}__${'tool' in step ? step.tool : ''}({})` : `tools.exec_command(${JSON.stringify({ cmd: command })})`;
    return { type: 'custom_tool_call', id: `ct${id}`, call_id: `c${id}`, name: 'exec', ...(script.namespace === undefined ? {} : { namespace: script.namespace }),
      input: `try { const r = await ${call}; text(typeof r === 'string' ? r : r.output ?? JSON.stringify(r)); } catch (e) { text('refused: ' + String(e)); }` };
  }
  // A tool that is not offered is still called, in the same way as its server's offered ones.
  const namespace = `mcp__${server}`;
  if ('tool' in step && tools.some(tool => tool.namespace === namespace)) {
    return { type: 'function_call', id: `fc${id}`, call_id: `c${id}`, namespace, name: step.tool, arguments: '{}' };
  }
  const shell = tools.find(tool => ['exec_command', 'shell_command', 'shell'].includes(String(tool.name)));
  const [name, args] = command === null ? [`mcp__${server}__${'tool' in step ? step.tool : ''}`, {}]
    : shell?.name === 'exec_command' ? ['exec_command', { cmd: command }]
      : shell?.name === 'shell' ? ['shell', { command: ['/bin/bash', '-c', command] }] : ['shell_command', { command }];
  return { type: 'function_call', id: `fc${id}`, call_id: `c${id}`, name, arguments: JSON.stringify(args) };
}
