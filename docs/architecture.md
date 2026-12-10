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
Stop reasons are represented but gain state-machine transitions only in M3.

## Approval and storage

The only implemented transition is `draft -> approved`. The canonical hash sorts
object keys, preserves array order and uses SHA-256 over validated JSON. State
binds plan ID/content, complete config and base commit. Approval repeats those
bindings in the same atomic state file; there is no separate approval-file crash
window. Reads validate records and current HEAD. No transition to execution exists.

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
