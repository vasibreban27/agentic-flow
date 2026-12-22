# M5: first personal release

Requested by the user on 2026-12-21, together with a pilot on a real project.
Source of scope: the M5 row in `docs/AGENTIC_FLOW_MVP.md` and section 13.

| Item | Status |
| --- | --- |
| Usage ledger and `flow usage` | implemented |
| Call and run-time limits in sequential builds | implemented |
| Dependency links and ignored check output in parallel worktrees | implemented |
| Nested `hooks/` source folders | implemented |
| `flow debug`, `flow refactor`, `flow review` | implemented |
| MCP configuration | remote servers, [ADR 0009](decisions/0009-remote-mcp-servers.md); local ones blocked, [ADR 0005](decisions/0005-mcp-blocked-gate.md) |
| CLI guide | [user-guide.md](user-guide.md) |
| Live cross-provider smoke | see [M5 pilot](m5-pilot.md) |

## Usage and limits

- Every provider call is reserved in `.flow/usage/<plan-id>.json` before dispatch
  and completed afterwards. An interrupted call stays `started` and still counts.
- `maxAgentCalls` covers planning, tasks and review of one plan id. A sequential
  build stops with `limit`; a review above the limit is refused before any state
  change. Calls made before this version are not in the ledger; task attempts from
  the state are still counted.
- `maxRunMinutes` is a window per `build` or `resume` invocation. It is checked
  before each task and also caps the provider call. Checks keep their own timeout,
  so a run can end later than the window. The stop is resumable.
- `flow usage` reports totals per provider with `reportedBy`. It never adds tokens
  across providers and never estimates a missing value.

## Parallel worktrees

- `execution.worktreeLinks` lists directories such as `node_modules` that Flow
  links from the primary checkout. Each must exist and be ignored by Git. Flow
  never installs anything.
- Linked directories are shared: a check that writes into one changes it for both
  workers and the primary checkout.
- Files ignored by Git (caches, `__pycache__`) no longer stop a worker or the
  integration. Dispatch still needs a pristine worktree, and the integration
  worktree starts fresh.
- An installed Python package in editable mode points at the primary checkout. Set
  the import path in the check instead, for example `-o pythonpath=src` for pytest.

## Protected paths

Only a root `hooks/` folder is protected by name, plus `.husky` and `.githooks`
anywhere. Independently, Flow refuses to commit any file inside the effective Git
hooks directory, including one set through `core.hooksPath`.

## Shortcuts and standalone review

- `flow debug` and `flow refactor` are planning calls with their own skill. They
  store an ordinary draft; approve, build, verify and resume are unchanged.
- Flow enforces the size: one task for debug, at most four for refactor, only
  `implement` tasks, and a process check on each. The planner is read-only, so a
  debug plan states a cause from reading the code, not from a reproduction. Flow
  does not check that a regression test failed before the fix.
- `flow review` needs no plan. It reviews tracked changes against HEAD or, with
  `--base`, the commits since the fork point. Changed protected files are named
  but never sent; untracked files are listed as not reviewed. If the repository
  changes during the call, no report is stored. It reports findings and changes no
  plan state.

## After M5

Requested by the user on 2026-12-21:

- `flow clean` removes worktrees only for the current repository, only with
  `--confirm`, and only when every commit is on the feature branch by patch. A wave
  whose result is not in the plan state keeps its worktrees. Leases whose repository
  is gone are listed as `orphaned` and never removed.
- `flow configure` adds one provider or process check; `flow doctor` explains what
  blocks a configured provider. Neither calls a model.
- `npm pack` produces an installable package. Nothing is published.
- `flow resume` tells the agent why its last attempt failed, `flow fix` repairs blocking
  review findings, and `defaultProvider` is used when `--provider` is omitted
  ([ADR 0006](decisions/0006-retry-and-review-fix.md)).
- Agents read only the project, system files and named directories
  ([ADR 0007](decisions/0007-confined-agent-reads.md)).

- Newer provider CLIs are accepted after a local check, and agents can use remote MCP servers.
  The user asked for both on 2026-12-22 ([ADR 0008](decisions/0008-newer-cli-versions.md),
  [ADR 0009](decisions/0009-remote-mcp-servers.md)).

Still open: a live run with a real MCP server, local MCP servers and native Windows provider execution.
