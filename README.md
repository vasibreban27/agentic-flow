# Agentic Flow

A local-first, provider-agnostic software engineering toolkit. Deterministic code
will own execution, approval and evidence; existing coding-agent CLIs will supply
reasoning. Target projects can use any language or framework.

This repository implements the **M0–M5 workflow**; see the
[user guide](docs/user-guide.md) to use it on a project. Real `plan`, `build`,
`verify` and `resume` are available through configured providers. Sequential
build remains the default; M4 adds an explicit two-worker option on the pinned
Linux runtime. Both provider orders completed the M3 smoke, and linked worktree
builds passed the narrow M4 smoke. Broader provider and platform behavior
remains unverified. The fake provider is a deterministic planning fixture and
cannot write task files. See the [M3 walkthrough](docs/m3-manual-test.md) and
[M4 native evidence](docs/m4-native-smoke.md).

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
MCP servers are not supported yet and must stay empty, and the only check is the manual `human-review`. The fake fixture owns `example.txt`
but never creates or edits it. Approval is required before any build.
Each plan also has an append-only journal, `.flow/state/<id>.jsonl`, with one event per state change.

`flow attest <plan-id> <check-id> [--task <task-id>] --confirm` records that a person
completed every item of a manual check's checklist. It needs an approved plan and
`--confirm`, and binds the record to the plan hash and the current HEAD, so a new
commit invalidates it. Build and verify run approved process checks.

`flow build <plan-id> --provider <id>` runs an approved plan's `implement`, `docs` and
`experiment` tasks one at a time. It refuses an unapproved or changed plan, a dirty
tree, a detached HEAD, a protected branch (`branches.protected` in the config) and a
HEAD that is not the plan base. After each task Flow compares Git's view of the
working tree with the task's `owns`, runs the task's process checks, and only then
stages exactly the changed paths and commits them with `Flow-Plan` and `Flow-Task`
trailers. The fake provider refuses `workspace-write` access, so a build with it blocks
on the first task; real providers are configured as described below.

For two independent tasks, set `execution.maxParallel` to `2` **before** approving
the plan, then run `flow build <plan-id> --provider <id> --parallel 2`. This is an
explicit opt-in: Flow selects at most two nonoverlapping tasks, runs them in
separate detached worktrees, saves each result, cherry-picks verified commits
in plan order into an integration worktree, reruns approved checks there, and
fast-forwards the clean feature branch only if its HEAD still matches. Worktrees
remain for inspection; `flow clean` lists them and removes finished ones. Use `flow resume <plan-id>
--provider <id> --parallel 2` for a saved wave; an interrupted worker call is
never repeated automatically. The pinned Linux adapters recheck native sandbox
and configuration prerequisites in each linked root. Native Windows provider
execution remains unverified.

`flow usage <plan-id>` lists every recorded provider call of a plan and totals per
provider. Unknown values stay `null`. `execution.maxAgentCalls` limits planning,
task and review calls together; `execution.maxRunMinutes` limits one build or resume.

`flow debug` and `flow refactor` create small plans for a bugfix or a restructuring;
`flow review` reviews a diff without a plan. See the [user guide](docs/user-guide.md).

`flow discover` shows the project profile Flow derives from Git's file list
(modules by manifest, CI and instruction files) and caches it in `.flow/cache/`.
`flow context <plan-id> <task-id>` shows the exact prompt a build would send for a
task, with the token estimate and what was included or pruned. Neither command
calls a model; repository text in the prompt is redacted and marked as untrusted.

### Real providers

`plan`, `build` and `verify --review` also accept `--provider claude` or `--provider codex`.
Each provider runs only from settings in `.flow/config.json`; Flow never guesses a
path or a model name. Add them with `flow configure provider`, or by hand (absolute
paths, one model per tier), then run `flow doctor`:

```json
"providers": {
  "claude": {
    "executable": "/abs/path/to/claude", "home": "/abs/home", "configDirectory": "/abs/flow-claude-config",
    "models": { "economy": "<model>", "balanced": "<model>", "advanced": "<model>" }
  },
  "codex": { "executable": "...", "home": "...", "configDirectory": "...", "models": { "...": "..." },
             "reviewedHookHashes": ["<sha256 of each reviewed hook>"] }
}
```

`providers` is part of the configuration, so editing it invalidates approval of
existing plans: create a new draft. An unconfigured provider is an error. These
paths were exercised with scripted adapters and the narrow M3 live smoke recorded in
[provider compatibility](docs/provider-compatibility.md). Inspect the config and plan
in a disposable repository before approving a run.

`flow plan "<goal>" --provider claude --id <plan-id>` composes a planning prompt, asks
the planner read-only for a plan, then sets `schemaVersion`, `id` and `baseCommit`
itself and validates the result before storing a draft. Review it, then `approve`.

`flow verify <plan-id> [--review --provider <id>]` runs on a built plan. It needs a
`flow attest` for every manual check at the current HEAD, re-runs every process check
at HEAD, and ends `complete` or `blocked`. With `--review` a read-only reviewer
inspects the plan diff (capped at 256 KiB); `high` and `critical` findings block, lower
ones are kept in `.flow/reports/<plan-id>-review.json`. `--review` is required when any
task is `sensitive`.

`flow resume <plan-id> [--provider <id>] [--parallel 2]` uses the saved checkpoint. It skips verified
tasks, retries an unverified task only when the working tree is clean and its attempt
limit allows it, and reconciles a Flow commit left between Git and the state write.
It then continues build or final verification. Supply `--provider` when build work or
a review remains. A changed HEAD, dirty worktree, scope or decision stop requires
inspection; resume never clears those automatically. Manual attestations are still
required at the current HEAD before final verification.

Plan IDs are unique; rerunning with the same ID fails. Approval binds the validated
plan, complete configuration and current base commit. Changes invalidate status
and approval: create a new draft with a new ID after review. This is a local
integrity gate, not a cryptographic signature or protection against hostile local writers.
`doctor` probes version/help commands only and labels enforcement as unverified.
Errors go to stderr with exit status 1; commands otherwise print JSON. `build`,
`verify` and `resume` exit with 2 when the plan ends `blocked`. `build` and `resume`
check the Git commit identity before the first provider call.

## Recovery and limits

JSON replacement uses same-directory private temporary files and rename. A crash
before rename leaves the previous snapshot; abandoned `*.tmp` files are ignored.
A crash between plan and draft writes leaves an incomplete draft, which fails
closed and reserves that plan ID. Use a new ID for an incomplete draft.
State is written before its journal event, so a crash can leave the journal one event
behind; the next state save repairs it, a torn last journal line is discarded, and any
other journal corruption fails closed. `flow status` never repairs.

The exclusive `.flow/state/mutation.lock` prevents cooperating CLI writers. If a
crash leaves it behind, confirm that no Flow invocation is active, inspect the
stored PID and artifacts, and remove only that lock manually. Never remove an
active lock. No automatic stale-lock guessing or JSON repair is provided.

Real adapters are constructed by the CLI only from `providers` in the config. The
pinned WSL2 smoke passed; native Windows execution remains unverified. Native
hook installation and MCP integration are not implemented. Process checks run
inside `build`, its M4 integration gate and `verify`. Paths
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
home/configuration paths and explicit model IDs per tier. The CLI constructs an
adapter only when a configured provider is requested. `executeValidated` validates the envelope and expected Zod output;
semantic plan/path validation still follows before persistence.

Support is deliberately narrow: pinned Linux versions, no MCP, no unknown settings
profiles, read-only readers and sandboxed shell-only developers. Tests use synthetic
events and disposable processes, never accounts or live models. See
[compatibility and limits](docs/provider-compatibility.md),
[M2 plan](docs/m2-plan.md) and [the adapter decision](docs/decisions/0003-provider-adapters.md).
