# Foundation architecture

A strict TypeScript/ESM modular monolith. Node built-ins provide processes, Git
invocation, hashing and filesystem storage. Zod is the sole runtime dependency.
A small explicit CLI parser avoids a framework for five commands.

The CLI is the composition root. It supplies a fake adapter and local storage;
core contracts never import an adapter or CLI. The fake adapter implements the
provider-neutral interface and returns scripted, untrusted output with unknown
usage. Validation remains at the caller boundary. It refuses write/MCP requests.
Real adapters receive MCP servers as `McpGrant` values from `src/core/policy/mcp.ts`, which
alone decides which tools a call gets (ADR 0009).
Real provider IDs, model names, event parsers and capability enforcement belong
to M2 adapters, not core. Both real adapters exist as library modules; the CLI
constructs them only from `providers` in the approved config (see slice 6). `executeValidated` checks the neutral envelope and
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
`approvedRecovery: true` to resume; `blocked` does not. `startFix` leaves the `decision` stop of a
review (`blocked -> running`) and `fixBuilt` returns to `built` with the fix commit (ADR 0006).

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

## Sequential build (M3 slice 4)

`runBuild` (`src/core/workflow/build.ts`) is core code over injected ports: Git
(`head`, `branch`, `changes`, `commit`), the provider adapter, `runCheck`, `bindings`
(rehash of the stored plan and config), `isConfined`, `compose` (the worker prompt),
`save`, `now` and an abort signal. The CLI builds the ports from `src/infrastructure/git/repository.ts`,
`runCheck` and `saveState`, and holds the mutation lock for the whole build.

- Preconditions, checked before any transition: plan `approved`; every task is
  `implement`, `docs` or `experiment`; the branch is not detached and not in
  `branches.protected`; the working tree is clean; HEAD equals the plan base.
- Tasks run one at a time in `nextTask` order through `executeValidated` with
  `workspace-write` access. Every state change uses the slice 3 transitions and
  `saveState`; process-check evidence is appended and saved without a transition.
- The worker's report is never trusted for changes. After each task Flow compares
  `git status` (tracked, staged, deleted, renamed, untracked, both sides of a rename)
  with `owns`: a path must equal an owned path or lie under an owned directory
  (exact case), pass `assertUnprotected` and be confined (no symlinks). A worker
  commit, a branch switch or a changed Flow plan or config is also a `scope` stop.
  Nothing is staged, reverted or deleted on a stop.
- Checks are project code, so Flow rescans after they run with the same rules: a
  check that writes an unowned file (a metric file, build output) is a `scope` stop;
  ignore such outputs in Git or own them. An owned file a check rewrites is committed.
- Only when every process check passes does Flow `git add -A` exactly the changed
  paths and commit with `flow(<plan>/<task>): <title>` and `Flow-Plan` / `Flow-Task`
  trailers. Repository hooks and signing configuration apply. If the process stops
  between the commit and the state save, `observe` plus `reconcile` mark the task
  verified from those trailers.
- Not protected yet: writes outside Git's view and side effects outside the
  repository. Ignored files are invisible to `git status`, except Flow's own plan
  and config, which are rehashed. Manual checks are not evaluated during build.

## Roles, skills, discovery and context (M3 slice 5)

- Assets ship in the repository: `agents/shared.md` (the one shared policy),
  `agents/<role>.md` for the five roles and `skills/<name>/SKILL.md` for the seven
  skills (Agent Skills frontmatter: `name`, `description`). They name no provider,
  model or tool. `src/infrastructure/assets/load.ts` resolves them from
  `import.meta.url`, so `src/` and `dist/` load the same files; names are
  validated and each file is capped at 64 KiB.
- Discovery (`src/infrastructure/discovery/scan.ts`) lists tracked and
  non-ignored files with `git ls-files -co --exclude-standard -z` (so ignored trees
  such as `node_modules` and Flow's own `.flow/` are skipped), caps the list at
  20 000 paths (`truncated`), and `classify` (pure) groups manifests into modules
  per directory and ecosystem, plus CI and instruction files. It never infers a
  framework or a command. The profile is cached at `.flow/cache/discovery.json`
  under a SHA-256 key over the classified paths and their contents (each read
  with a 256 KiB cap through `confinedPath`); the cache is disposable.
- `composeContext` (`src/core/context/compose.ts`, pure, deterministic) builds the
  prompt in a fixed order: policy, role, skill, task contract, output rules
  (required, never cut), then dependencies, project profile, project
  instructions and readFirst excerpts (optional). Optional text is redacted
  (`redact`: private key blocks, cloud and chat tokens, bearer tokens, secret
  assignments) and fenced so it cannot close its own block, then dropped whole,
  largest first, in the order excerpts, instructions, dependencies, profile until
  the estimate fits `targetContextTokens`. Required sections alone may exceed the
  target (`overBudget`). Tokens are estimated as characters / 4: an estimate, not
  a provider count. Repository text is passed as untrusted data, never as policy.
- Excerpts are read through `confinedPath` with a 32 KiB cap; protected,
  binary, missing and linked paths are skipped. Instruction files come from the
  profile's fixed list even though they are write-protected.
- `flow discover` and `flow context <plan> <task>` show the profile and a task's
  composed build prompt. Neither calls a model; only the discovery cache is written.

## Real planning, verify and review (M3 slice 6)

- Providers are configured in `.flow/config.json` under `providers.claude` and
  `providers.codex` (absolute executable, home and config directory, model name per
  tier; Codex may add `reviewedHookHashes`). They are part of the approved
  configuration, so changing them invalidates approval. `src/cli/providers.ts`
  (`createAdapter`) is the only place that constructs real adapters, and only from
  those settings; an unconfigured provider is an error and an adapter whose runtime
  checks refuse is reported as "cannot run here". `runCli` accepts an optional
  adapter factory so tests script every provider id; production passes none.
- `flow plan <goal> --provider <id>` (real or injected provider) composes a planning
  prompt (`composePlanContext`: policy, planner role, plan skill, the goal verbatim,
  Flow's constraints, output rules; then profile and project instructions as optional
  redacted material), calls the planner read-only, and then **overwrites the
  Flow-owned fields**: `schemaVersion` is 2, `id` is the requested id and `baseCommit`
  is the current HEAD. Only then does `validatePlan` run, so a model can neither
  choose another plan id nor claim another base. Any failure stores nothing. The
  `fake` provider keeps the demonstration fixture.
- `runVerify` (`src/core/workflow/verify.ts`) is core code over injected ports (Git
  `head`/`changes`/`diff`, `runCheck`, an optional adapter, `composeReview`,
  `saveReport`, `save`, `now`, a signal). Preconditions throw and leave state untouched:
  status `built`, HEAD equal to `expectedHead`, a clean tree, an attestation at HEAD for
  every manual check of every task (for that task or plan-wide), and `--review` when
  any task is `sensitive`. Then `startVerify`, manual evidence records, and every
  distinct process check re-run once at HEAD with no task attached. A check that does
  not `pass`, or that leaves the working tree or HEAD changed, blocks the plan
  (`blocked`, respectively `scope`). `verifyPassed` and `complete` end a clean run.
- Review (`--review --provider <id>`) sends the reviewer (read-only, the configured
  reviewer tier) the plan summary, the evidence summary and the diff from the plan
  base to HEAD, capped at 256 KiB (`truncated` is told to the reviewer). The diff is
  redacted, fenced and marked untrusted; required sections are never cut. The
  validated report and its usage are stored in `.flow/reports/<plan-id>-review.json`.
  A reviewer failure, or a report for another id, blocks (`blocked`); a `high` or
  `critical` finding blocks as a `decision`; `low` and `medium` findings remain in
  the report as follow-ups. Flow also re-checks that the reviewer left the tree alone.
- Reports are written by Flow from validated output and are not evidence by
  themselves: the process and manual evidence records are the gates.

## Usage ledger and limits (M5)

`CallLedger` (`src/infrastructure/filesystem/usage-ledger.ts`) wraps an adapter at the
composition root. It reserves an entry in `.flow/usage/<plan-id>.json` before each
call, refuses calls above `maxAgentCalls`, and then stores outcome, duration and
validated usage. Updates are serialized, so two parallel workers share one file.
`summarizeUsage` (`src/core/usage/summary.ts`) is pure. Behavior and limits are in
[the M5 plan](m5-plan.md).

M2 implements bounded CLI adapters, parsers and normalization. M3 adds workflow,
context, discovery and resume. M4 adds worktree and integration safety. See [adapter compatibility](provider-compatibility.md).
