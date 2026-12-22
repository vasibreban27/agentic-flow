# ADR 0005: MCP stays a documented blocked gate in M5

Status: accepted 2026-12-21 for M5. Superseded for remote servers by
[ADR 0009](0009-remote-mcp-servers.md); local servers stay blocked.

## Context

M5 lists optional, explicitly approved MCP configuration. The specification also
says to refuse a run when a provider cannot isolate or audit its MCP tools, and it
allows M5 to exit with a documented blocked gate. Until now `mcp.enabledServers`
was accepted and silently ignored.

## Decision

- A non-empty `mcp.enabledServers` is a configuration error. Flow never pretends a
  server is active.
- Adapters keep passing an empty, strict MCP configuration and keep rejecting
  requests that name servers.

A local MCP server is a separate process. Nothing tested so far shows that the
providers' workspace sandbox covers it, so a "read-only" server would be a claim,
not an enforced limit.

Checked again on 2026-12-21: Claude Code's documentation states that local MCP servers
run outside its sandbox, with the user's own access
([Bash sandboxing](https://code.claude.com/docs/en/sandboxing)). The provider sandbox
therefore cannot enforce a read-only server; Flow would have to isolate the server
process itself. The gate stays closed until a project needs a specific server.

## To open the gate

1. A real need, with one reviewed read-only server.
2. A server definition in the approved configuration (absolute executable,
   arguments, purpose, allowed tool names), and server ids declared per task.
3. A separately approved live smoke per provider that shows only the allowed tools
   are reachable and records what the server process can read and write.
