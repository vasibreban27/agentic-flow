import { z } from 'zod';
import type { McpGrant } from '../contracts/adapter.js';
import { planSchema } from '../contracts/schemas.js';
import type { Config, Plan, PlanTask } from '../contracts/schemas.js';


export function validateMcp(config: Config): void {
  const servers = config.mcp.servers ?? {};
  for (const id of config.mcp.enabledServers) {
    if (!Object.hasOwn(servers, id)) throw new Error(`MCP server ${id} is enabled but not defined in mcp.servers`);
  }
  for (const [id, server] of Object.entries(servers)) {
    const tools = [...server.readTools, ...server.writeTools];
    // Providers build tool names as mcp__<server>__<tool>.
    if (id.includes('__')) throw new Error(`MCP server id ${id} cannot contain two underscores in a row`);
    if (tools.length === 0) throw new Error(`MCP server ${id} needs at least one allowed tool`);
    if (new Set(tools).size !== tools.length) throw new Error(`MCP server ${id} names a tool twice`);
  }
}

function enabled(config: Config, id: string) {
  const server = config.mcp.enabledServers.includes(id) ? config.mcp.servers?.[id] : undefined;
  if (server === undefined) throw new Error(`MCP server ${id} is not enabled in .flow/config.json`);
  return server;
}
function grant(config: Config, id: string, write: boolean): McpGrant {
  const { url, tokenEnv, readTools, writeTools } = enabled(config, id);
  return { id, url, tokenEnv, tools: write ? [...readTools, ...writeTools] : [...readTools] };
}

export function assertTaskMcp(config: Config, task: PlanTask): void {
  const uses = task.mcp ?? [];
  if (new Set(uses.map(use => use.server)).size !== uses.length) throw new Error(`Task ${task.id} names an MCP server twice`);
  for (const { server, access } of uses) {
    const { readTools, writeTools } = enabled(config, server);
    if (access === 'write' && writeTools.length === 0) throw new Error(`Task ${task.id}: MCP server ${server} has no write tools`);
    if (access === 'read' && readTools.length === 0) throw new Error(`Task ${task.id}: MCP server ${server} has no read tools`);
  }
}

// What one developer call may reach: only what its approved task declares.
export function taskGrants(config: Config, task: PlanTask): McpGrant[] {
  return (task.mcp ?? []).map(use => grant(config, use.server, use.access === 'write'));
}
// A planner only reads, and only from servers a person named on the command line.
export function plannerGrants(config: Config, ids: readonly string[]): McpGrant[] {
  return ids.map(id => {
    const found = grant(config, id, false);
    if (found.tools.length === 0) throw new Error(`MCP server ${id} has no read tools for planning`);
    return found;
  });
}
// What the planner may put in a task. Shortcut plans never write to an external server.
export function offeredTools(config: Config, write: boolean) {
  return config.mcp.enabledServers.map(server => {
    const { purpose, readTools, writeTools } = enabled(config, server);
    return { server, purpose, readTools, writeTools: write ? writeTools : [] };
  });
}
// The same grants, described for the agent that receives them.
export function describeGrants(config: Config, grants: readonly McpGrant[], task?: PlanTask) {
  return grants.map(({ id, tools }) => {
    const { purpose, writeTools } = enabled(config, id);
    return { server: id, purpose: task?.mcp?.find(use => use.server === id)?.purpose ?? purpose, tools,
      writes: tools.some(tool => writeTools.includes(tool)) };
  });
}
// Shown when a person approves: these effects leave the repository and Flow cannot undo them.
export function externalWrites(plan: Plan, config: Config): string[] {
  return plan.tasks.flatMap(task => (task.mcp ?? []).filter(use => use.access === 'write')
    .map(use => `Task ${task.id} may use ${use.server}: ${enabled(config, use.server).writeTools.join(', ')} (${use.purpose})`));
}

// Structured output wants every property to be required, so `mcp` is offered only when it can be used.
export function planOutputSchema(config: Config): Record<string, unknown> {
  const schema = z.toJSONSchema(planSchema, { target: 'draft-7' }) as unknown as {
    properties: { tasks: { items: { properties: Record<string, unknown>; required: string[] } } } };
  const task = schema.properties.tasks.items;
  if (config.mcp.enabledServers.length === 0) delete task.properties.mcp;
  else task.required = [...task.required, 'mcp'];
  return schema;
}
