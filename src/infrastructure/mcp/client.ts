import { z } from 'zod';
import type { McpGrant } from '../../core/contracts/adapter.js';

export interface McpTool { name: string; description: string; readOnly: boolean | null; destructive: boolean }

const version = '2025-06-18';
const sizeLimit = 4 * 1024 * 1024;
const listSchema = z.object({
  tools: z.array(z.object({
    name: z.string().min(1).max(256), description: z.string().optional(),
    annotations: z.object({ readOnlyHint: z.boolean().optional(), destructiveHint: z.boolean().optional() }).optional(),
  })).max(2000),
  nextCursor: z.string().optional(),
});

// Asks one remote server for its tools over streamable HTTP. It calls no tool. Redirects are
// refused, so the token reaches only the address in the approved configuration.
export async function listTools(server: { url: string; tokenEnv: string | null }, env: NodeJS.ProcessEnv = process.env): Promise<McpTool[]> {
  const token = server.tokenEnv === null ? null : env[server.tokenEnv];
  if (token === undefined || token === '') throw new Error(`the environment variable ${server.tokenEnv} is not set`);
  const signal = AbortSignal.timeout(20_000);
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
    ...(token === null ? {} : { authorization: `Bearer ${token}` }) };
  let id = 0;
  const send = async (method: string, params: unknown, notify = false): Promise<unknown> => {
    if (!notify) id += 1;
    let response: Response;
    try {
      response = await fetch(server.url, { method: 'POST', headers, redirect: 'error', signal,
        body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notify ? {} : { id }) }) });
    } catch (error) {
      throw new Error(signal.aborted ? 'it did not answer in time' : `it could not be reached (${reason(error)})`);
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw new Error(token === null ? `it needs a token (HTTP ${response.status})` : `it rejected the token (HTTP ${response.status})`);
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`it answered HTTP ${response.status}`); }
    const session = response.headers.get('mcp-session-id');
    if (session !== null) headers['mcp-session-id'] = session;
    if (notify) { await response.body?.cancel(); return undefined; }
    return await answer(response, id);
  };
  const started = z.object({ protocolVersion: z.string().max(64) }).safeParse(await send('initialize', {
    protocolVersion: version, capabilities: {}, clientInfo: { name: 'agentic-flow', version: '0.1.0' } }));
  if (!started.success) throw new Error('it did not answer like an MCP server');
  headers['mcp-protocol-version'] = started.data.protocolVersion;
  await send('notifications/initialized', {}, true);
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const listed = listSchema.safeParse(await send('tools/list', cursor === undefined ? {} : { cursor }));
    if (!listed.success) throw new Error('it returned an invalid tool list');
    tools.push(...listed.data.tools.map(tool => ({
      name: tool.name, description: (tool.description ?? '').replace(/\s+/g, ' ').slice(0, 160),
      readOnly: tool.annotations?.readOnlyHint ?? null, destructive: tool.annotations?.destructiveHint === true && tool.annotations.readOnlyHint !== true,
    })));
    cursor = listed.data.nextCursor;
    if (cursor === undefined) break;
  }
  if (headers['mcp-session-id'] !== undefined) {
    await fetch(server.url, { method: 'DELETE', headers, redirect: 'error', signal }).then(response => response.body?.cancel()).catch(() => undefined);
  }
  return tools;
}

function reason(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error ? (cause as NodeJS.ErrnoException).code ?? cause.message : error instanceof Error ? error.message : 'unknown error';
}

// The answer is one JSON body or an event stream that also may carry unrelated messages.
async function answer(response: Response, id: number): Promise<unknown> {
  const events = (response.headers.get('content-type') ?? '').includes('text/event-stream');
  const decoder = new TextDecoder();
  let text = '';
  const parse = (body: string): { result: unknown } | null => {
    let message: Record<string, unknown>;
    try { message = JSON.parse(body) as Record<string, unknown>; } catch { return null; }
    if (message === null || typeof message !== 'object' || message.id !== id) return null;
    if (message.error !== undefined) throw new Error('it returned an error');
    return { result: message.result };
  };
  if (response.body === null) throw new Error('it sent an empty answer');
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > sizeLimit) throw new Error('its answer is too large');
    if (!events) continue;
    const blocks = text.split(/\r?\n\r?\n/);
    text = blocks.pop() ?? '';
    for (const block of blocks) {
      const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      const found = parse(data);
      if (found !== null) return found.result; // leaving the loop closes the stream
    }
  }
  const found = events ? null : parse(text);
  if (found === null) throw new Error('it did not answer the request');
  return found.result;
}

// Providers skip a server they cannot reach and keep going, so Flow checks before it pays for a call.
export async function assertServersReady(grants: readonly McpGrant[], writable: (id: string) => readonly string[]): Promise<void> {
  for (const grant of new Map(grants.map(item => [item.id, item])).values()) {
    let tools: McpTool[];
    try { tools = await listTools(grant); }
    catch (error) { throw new Error(`MCP server ${grant.id} is not ready: ${error instanceof Error ? error.message : String(error)}`); }
    const wanted = new Set(grants.filter(item => item.id === grant.id).flatMap(item => item.tools));
    for (const name of wanted) {
      const tool = tools.find(item => item.name === name);
      if (tool === undefined) throw new Error(`MCP server ${grant.id} has no tool ${name}`);
      if (!writable(grant.id).includes(name) && (tool.readOnly === false || tool.destructive)) {
        throw new Error(`MCP server ${grant.id} says ${name} can change data; move it to writeTools`);
      }
    }
  }
}
