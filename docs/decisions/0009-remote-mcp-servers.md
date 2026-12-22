# 0009: Remote MCP servers with named tools

Date: 2026-12-22. Status: accepted. Supersedes 0005 for remote servers.

## Context

The user wants agents to reach external applications. ADR 0005 kept MCP closed because a
local server is a separate process that runs outside the provider sandbox, with the
user's own access. A remote server starts nothing on this computer.

## Decision

- Only remote servers over `https`. Plain `http` is accepted for this computer only. There
  is no field for a command, so Flow never starts a local server.
- `mcp.servers.<id>` holds the address, the purpose, the allowed tools and the name of an
  environment variable with the token. The token itself is never stored in the project,
  shown, or put in a command line. Addresses with credentials are refused.
- Tools are named one by one, in `readTools` or `writeTools`. All others are denied.
- A task lists the servers it needs in `mcp`, with `read` or `write` access and a purpose.
  Only `write` access includes the write tools. The approval covers the plan and the
  configuration, so changing either invalidates it. `plan` and `approve` list the external
  changes that a plan allows.
- A planner gets the read tools of servers named with `--mcp`. Reviewers get none.
  `debug` and `refactor` plans cannot write to a server.
- Before a paid call Flow lists the server's tools itself. It stops when the token is
  missing, the server does not answer, a tool does not exist, or a tool in `readTools` is
  declared by the server as changing data.
- Codex gets the token in an environment variable that its commands do not inherit. Claude
  gets it in a private file under `~/.agentic-flow`, removed after the call; sandboxed
  commands cannot read that directory.

## Consequences

- Flow cannot undo what a write tool changed, and a retried task could repeat it. The
  retry prompt says so, but the agent decides.
- Read-only is enforced by the tool names the user allows. Flow compares them with what the
  server declares, but a server can be wrong about its own tools.
- Text from a server is untrusted and can try to steer an agent. An agent that may also
  write to a server could be led to send project content there. Prefer read access.
- Servers that need an interactive OAuth sign-in and accept no token do not work.
- After a crash the private file can remain until a later Claude call with MCP removes files
  older than a day.
