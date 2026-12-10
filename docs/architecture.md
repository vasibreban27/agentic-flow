# Foundation architecture

A strict TypeScript/ESM modular monolith. Node built-ins provide processes, Git
invocation, hashing and filesystem storage. Zod is the sole runtime dependency.
A small explicit CLI parser avoids a framework for five commands.

The CLI is the composition root. It supplies a fake adapter and local storage;
core contracts never import an adapter or CLI. The fake adapter implements the
provider-neutral interface and returns scripted, untrusted output with unknown
usage. Validation remains at the caller boundary. It refuses write/MCP requests.
Real provider IDs, model names, event parsers and capability enforcement belong
to M2 adapters, not core. Both real adapters now exist as library modules; the CLI
still registers only fake. `executeValidated` checks the neutral envelope and
caller-selected Zod payload; semantic validation remains separate.

## Data contracts

`src/core/contracts/schemas.ts` owns strict schemas for configuration, tasks/plans
and state (version 2) and for usage, task/review reports and approval (version 1). Unknown fields fail.
`npm run schemas` generates draft-7 JSON Schema into `schemas/`; do not edit those
artifacts. Structural JSON Schema alone cannot enforce dependency graphs or safe
filesystem paths. M2 fixtures round-trip plan/task/review schemas through both
parsers locally. Full native schema acceptance remains unverified without a new
approved live test; no cross-provider native compatibility claim is made.

Plans use repository-relative forward-slash paths, complete Git commit IDs,
dependency/check identifiers, owned paths, acceptance criteria and optional-in-
meaning structured decisions (represented by an empty array when absent).
Check definitions use executable + args + cwd + timeout, never shell strings.
Arguments remain literal; command semantics still require human review.
`runCheck` (`src/infrastructure/checks/run-check.ts`) executes one approved process
check without a shell, with the runner's minimal environment, a finite timeout and
bounded output; stdout and stderr are never stored in the evidence record. Timeout,
spawn failure, cancellation and output-limit become outcome `error`. `exit-code`
passes only on exit 0; a non-zero exit is `fail`. A `metric` check also needs a
metric file that the run refreshed (missing before, or mtime, size or hash changed),
that is a confined, non-symlinked regular file of at most 64 KiB, and whose JSON
pointer value is a finite number meeting the comparison; otherwise `error`. A
cwd or metric path that already violates path policy (escape, symlink, junction)
is a configuration error: `runCheck` throws before starting the process. Only
library callers run checks so far; no CLI command does. Manual checks are never
run: `flow attest` records a person's attestation bound to plan hash and HEAD.
Usage has explicit nullable fields; unavailable is not zero.
Task reports are worker claims; a later engine must obtain independent evidence.
Stop reasons (`scope`, `decision`, `blocked`, `limit`) all map to the `blocked` plan status.

## Approval and storage

The canonical hash sorts
object keys, preserves array order and uses SHA-256 over validated JSON. State
binds plan ID/content, complete config and base commit. Approval repeats those
bindings in the same atomic state file; there is no separate approval-file crash
window. Reads validate records and current HEAD: `draft` and `approved` need HEAD to equal
the plan base commit; later statuses need `state.expectedHead`.

## Workflow state

`src/core/workflow/transitions.ts` holds pure functions (no I/O, input never mutated).
Each returns a new state with `seq + 1`, a `lastEvent` and a passing `assertConsistent`;
anything else throws. Plan status: `draft -> approved` (approve), `approved -> running`
(`startRun`), `running -> built` (`finishBuild`, all tasks verified), `built -> verifying`,
`verifying -> verified`, `verified -> complete`, and `running|verifying -> blocked` (`block`)
with `blocked -> running` (`resumeRun`). A `scope`, `decision` or `limit` stop needs
`approvedRecovery: true` to resume; `blocked` does not.

Task progress is `{ id, status, attempts, commit }`: `pending -> running` (`startTask`,
attempts + 1, one task at a time, dependencies verified) `-> built -> verified` (commit
recorded, `expectedHead` follows it) or `blocked`. A task that used all attempts turns
`startTask` into a `limit` block.

Every state change appends one event to `.flow/state/<id>.jsonl` (one strict JSON object
per line, at most 4096 bytes per line, 4 MiB per file, `seq` contiguous from 0). `saveState`
writes the state atomically first, then appends `state.lastEvent`. A crash in between leaves
the journal one event behind; the next `saveState` repairs it from the stored state's
`lastEvent`. A torn final line (no newline) is ignored and removed on the next append; any
other bad line, a gap or a duplicate `seq` fails closed. `status` is read-only and never repairs.

`reconcile` compares observed HEAD with `expectedHead`. If they match nothing changes. If
exactly one task is `built`, HEAD's parent is `expectedHead` and its `Flow-Plan:` / `Flow-Task:`
trailers name this plan and task, the Flow commit landed before the state write and the task
becomes `verified` (event `reconcile`). Any other HEAD movement is refused.

`.flow/config.json`, `.flow/plans/<id>.json` and `.flow/state/<id>.json` are bounded
JSON. The CLI never overwrites an existing plan ID or config. A short project
mutation lock serializes init/draft/approve operations. Temporary files use exclusive
creation, private permissions and file sync, then rename; POSIX also syncs the
directory. Windows atomic replacement is tested, but universal power-loss durability
is not guaranteed. Interrupted temporary files never become authoritative state.

## Trust boundaries

- Plan/config/provider outputs are untrusted inputs. Graph and path checks run
  before draft storage and again before approval/status.
- Existing ancestors are resolved for new paths. Symlinks/junctions, traversal,
  Windows ADS/device names and protected paths fail closed. No sensitive override
  exists yet. This cannot prevent concurrent hostile filesystem mutation.
- No automatic installs, inherited auth environment, raw transcript logs, provider
  calls or implicit network operations exist in the implemented application.
- Process execution uses `spawn` with `shell: false`, argument arrays, bounded
  stdin and combined output, finite timeouts and AbortSignal cancellation. Windows
  script wrappers are rejected. Executables resolve from absolute PATH entries
  before spawn, preventing implicit Windows cwd lookup. Output-limit and spawn
  failure are distinct results.
- Adapters pass an explicit invocation environment, not inherited credentials.
  Provider-specific environment names stay in adapters. The runner supports a
  bounded stdout/stdin exchange only for local readiness RPC. Codex hook metadata
  must match native effective trust and caller-reviewed hashes; no trust is written.
- Existing unsupported settings profiles block real adapters; settings are never
  read or overwritten. Native isolation prerequisites are rechecked per execution.
  These checks are not a production safety certification; the CLI enables no real
  workflow and M4 still owns independent worktree/scope/integration gates.
- POSIX process groups are the supported cancellation mechanism. Windows tree
  cleanup is best effort and visibly unverified. Neither establishes sandboxing.
- `doctor` records installation/version and advertised help flags. It never claims
  auth, sandbox, hooks or MCP isolation based on help text. It launches no model.

M2 implements bounded CLI adapters, parsers and normalization. M3 will add workflow,
context, discovery and resume. M4 will add worktree/integration safety; neither
future milestone is stubbed here. See [adapter compatibility](provider-compatibility.md).
