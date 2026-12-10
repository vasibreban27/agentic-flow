# Agentic Flow

A local-first, provider-agnostic software engineering toolkit. Deterministic code
will own execution, approval and evidence; existing coding-agent CLIs will supply
reasoning. Target projects can use any language or framework.

This repository implements the **M0–M2 foundation and provider adapters**. The current `plan`
command returns a deterministic demonstration fixture; it does not plan or
implement real work. No model is invoked by any implemented command.

## Development

Node.js 22.13+, Git and Python 3.12+ (for M0 setup tests) are required. WSL2/Linux is the first intended runtime for
future provider execution. The deterministic foundation is also tested on native
Windows; this does not establish native provider isolation or process-tree cleanup.

```sh
npm ci --ignore-scripts
npm run check
npm run schemas
node dist/cli/index.js --help
node dist/cli/index.js doctor
```

Run tests in disposable local repositories. Tests need permission to create
symlinks (junctions on Windows); the POSIX process-group test runs only on POSIX.
Tests never require credentials, provider installations or paid model calls.
Root dependencies and the npm lockfile are pinned. Installation scripts are disabled.

## Try the foundation

Inside a disposable Git repository with at least one commit:

```sh
node /absolute/path/to/agentic-flow/dist/cli/index.js init
node /absolute/path/to/agentic-flow/dist/cli/index.js plan "Demo task" --provider fake --id demo
# Inspect .flow/plans/demo.json and .flow/config.json before approval.
node /absolute/path/to/agentic-flow/dist/cli/index.js approve demo
node /absolute/path/to/agentic-flow/dist/cli/index.js status demo
```

Use an absolute Windows path instead when running PowerShell. `init` writes only
Flow-owned artifacts. Its `.flow/.gitignore` ignores all Flow artifacts, including
itself; existing project instructions, ignore files and provider settings are preserved.
MCP servers are empty by default, and the only check is the manual `human-review`. The fake fixture owns `example.txt`
but never creates or edits it. Approval grants no execution capability in M1.
Each plan also has an append-only journal, `.flow/state/<id>.jsonl`, with one event per state change.

`flow attest <plan-id> <check-id> [--task <task-id>] --confirm` records that a person
completed every item of a manual check's checklist. It needs an approved plan and
`--confirm`, and binds the record to the plan hash and the current HEAD, so a new
commit invalidates it. No CLI command runs process checks yet; the library function
that does is used by later workflow slices.

`flow build <plan-id> --provider fake` runs an approved plan's `implement`, `docs` and
`experiment` tasks one at a time. It refuses an unapproved or changed plan, a dirty
tree, a detached HEAD, a protected branch (`branches.protected` in the config) and a
HEAD that is not the plan base. After each task Flow compares Git's view of the
working tree with the task's `owns`, runs the task's process checks, and only then
stages exactly the changed paths and commits them with `Flow-Plan` and `Flow-Task`
trailers. Current limitation: the fake provider refuses `workspace-write` access, so
a CLI build blocks on the first task until real providers are wired in; the engine
itself is exercised by tests with inline adapters.

`flow discover` shows the project profile Flow derives from Git's file list
(modules by manifest, CI and instruction files) and caches it in `.flow/cache/`.
`flow context <plan-id> <task-id>` shows the exact prompt a build would send for a
task, with the token estimate and what was included or pruned. Neither command
calls a model; repository text in the prompt is redacted and marked as untrusted.

Plan IDs are unique; rerunning with the same ID fails. Approval binds the validated
plan, complete configuration and current base commit. Changes invalidate status
and approval: create a new draft with a new ID after review. This is a local
integrity gate, not a cryptographic signature or protection against hostile local writers.
`doctor` probes version/help commands only and labels enforcement as unverified.
Errors go to stderr with nonzero exit status; commands otherwise print JSON.

## Recovery and limits

JSON replacement uses same-directory private temporary files and rename. A crash
before rename leaves the previous snapshot; abandoned `*.tmp` files are ignored.
A crash between plan and draft writes leaves an incomplete draft, which fails
closed and reserves that plan ID. Use a new ID; recovery/resume automation is M3.
State is written before its journal event, so a crash can leave the journal one event
behind; the next state save repairs it, a torn last journal line is discarded, and any
other journal corruption fails closed. `flow status` never repairs.

The exclusive `.flow/state/mutation.lock` prevents cooperating CLI writers. If a
crash leaves it behind, confirm that no Flow invocation is active, inspect the
stored PID and artifacts, and remove only that lock manually. Never remove an
active lock. No automatic stale-lock guessing or JSON repair is provided.

Real adapters are available as library modules; the CLI still uses only the fake
adapter. No scheduler, worktrees, build/verify/resume, hook installation or MCP
integration is implemented. No commands execute configured checks yet. Paths
are conservative and reject all symlinks and sensitive paths, including secret
example files; sensitive task exceptions will require an explicit later policy.
Process execution is shell-free, bounded and uses a minimal environment, which
is **not a sandbox**. Windows cancellation attempts `taskkill /T /F` and reports
cleanup as unverified. POSIX cancellation kills the dedicated process group;
hostile descendants that detach require a real sandbox.

See the [specification](docs/AGENTIC_FLOW_MVP.md),
[foundation plan](docs/foundation-plan.md), [architecture](docs/architecture.md),
[M0 observations](docs/m0-followup.md), [verification](docs/verification.md)
and [decisions](docs/decisions/0001-foundation.md).
The owner has not selected a license; the npm package remains private.

## M0 diagnostics

The opt-in spike in `scripts/m0/` is separate from the Flow CLI. It prepares
version-pinned Linux tools and disposable structured-output, sandbox and hook
probes. Setup and live model calls each require explicit user approval; they
never run as part of `flow doctor` or CI. See the [setup and smoke runbook](docs/m0-smoke-plan.md).

M0 and M1 gates are complete as of 2026-12-04 on the documented WSL baseline.
Both providers passed the tested boundaries and explicit hook denial; deliberate
hook errors/malformed responses failed open. These spike results do not enable
real Flow execution.

## M2 adapters

`ClaudeAdapter` and `CodexAdapter` use the neutral `ProviderAdapter` contract with
an injectable process-runner function. Callers supply absolute native executable,
home/configuration paths and explicit model IDs per tier. No provider is registered
in the CLI yet. `executeValidated` validates the envelope and expected Zod output;
semantic plan/path validation still follows before persistence.

Support is deliberately narrow: pinned Linux versions, no MCP, no unknown settings
profiles, read-only readers and sandboxed shell-only developers. Tests use synthetic
events and disposable processes, never accounts or live models. See
[compatibility and limits](docs/provider-compatibility.md),
[M2 plan](docs/m2-plan.md) and [the adapter decision](docs/decisions/0003-provider-adapters.md).
