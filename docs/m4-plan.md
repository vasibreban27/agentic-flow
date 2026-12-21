# M4 handoff: isolated parallel execution and safety

Status: slices 1–6 implemented. Sequential M3 build remains the default; M4
parallel build is opt-in with `--parallel 2` and an approved `maxParallel=2`
configuration on the pinned Linux provider runtime. See
`docs/m3-manual-test.md` for a disposable manual run and
`docs/provider-compatibility.md` for the tested provider versions and limits.
The user explicitly requested M4 on 2026-12-20.

Source of scope: `docs/AGENTIC_FLOW_MVP.md` sections 8, 12 and 14, the M4
roadmap row, ADR 0004 and the M3 handoff. Keep core provider-neutral and
deterministic. Use fake providers and disposable repositories for tests.

## Exit gate

Two independent tasks with disjoint owned paths run in separate worktrees,
integrate deterministically, pass final checks and fast-forward the user's clean
feature branch only if its recorded HEAD still matches. An overlapping task or
unexpected change cannot integrate. A failed check, conflict or changed branch
leaves the user's branch unchanged and retains evidence for recovery. Native
hook denial and failure behavior must be observed in a disposable project before
claiming a provider's write mode is ready. `npm run check` passes on Windows and
Ubuntu; live provider calls require separate approval.

## Slices (one PR each)

1. **Wave selection.** Pick at most two eligible, independent tasks from one
   checkpoint in plan order. Reject ancestor/descendant, case-ambiguous and
   Unicode-ambiguous owned paths in the same wave; keep sensitive tasks alone.
   This is a pure core function. No parallel execution is enabled yet.
2. **Worktree lifecycle.** Create Flow-owned worktrees outside the primary
   checkout from a verified base commit. Record their paths and refs. Refuse
   unexpected existing directories and branch movement; retain failed
   worktrees. Never install dependencies automatically. Tests use disposable
   Git repositories, including interrupted creation and cleanup refusal.
3. **Isolated sequential build.** Route one task through a worktree and recheck
   scope, refs, bindings and check outputs there. The primary checkout remains
   untouched while a worker runs. Resolve the linked-root restriction in the
   adapters only after their native workspace and config gates are verified.
4. **Integration gate.** Cherry-pick verified task commits in plan order into a
   temporary integration branch/worktree, run approved final checks, then
   compare-and-fast-forward the feature branch. Stop with evidence on conflicts,
   failed checks or changed HEAD; reconcile the Git/state crash window.
5. **Parallel waves.** Dispatch at most two selected workers in separate
   worktrees, reserve budgets before calls, checkpoint each result, and
   integrate in deterministic plan order. Keep parallel mode opt-in. Test
   overlap, dependency order, one-worker fallback and crash recovery with fake
   providers.
6. **Native hook smoke and safety gate.** Verify deny and failure behavior for
   both installed providers in disposable repos and document the versions and
   limitations. Do not claim hooks are a sandbox. Enable live parallel write
   mode only when the native prerequisites and isolated worktree behavior pass.

## Boundaries

No M5 usage summary, MCP enablement or release packaging. No provider-account
changes, dependency installation, automatic push or production repository smoke.
Worktrees separate Git directories; native sandbox and permissions remain the
write-access boundary. Keep failed workspaces until an explicit, checked cleanup.

## Slice 2 evidence and limit

`createWorkerWorktree` records a lease manifest in a private directory
before asking Git to create a detached worktree. It checks the feature branch,
HEAD and clean primary checkout, and retains the lease on failure. Inspection
verifies Git's common directory. Release refuses dirty, attached or unexpected
HEAD worktrees, including ignored files. This infrastructure is not wired to
`flow build` yet. Worktree setup is limited to the existing repository contents;
no dependency setup or provider call is attempted.

Slice 6 moved new leases from the OS temporary directory to
`~/.agentic-flow/worktrees/`. The WSL instance restarted after the live runs,
and `/tmp` worktrees disappeared while their Git records remained. The durable
location preserves new lease/worktree files across that restart; validation still
accepts older temporary leases when they exist. The earlier live Flow runs
establish integration behavior, but do not establish recovery across a restart.

## Slice 3 evidence and limit

`executeTask` now contains the shared task invocation, scope checks, approved
checks and Flow-owned commit used by M3. `runIsolatedTask` uses that same path
with an approved checkpoint and a recorded detached worktree. Fake-provider
tests show the task and check run in that worktree while the feature checkout
stays unchanged; out-of-scope changes, changed bindings and a moved feature
branch block. The worktree commit is retained for the integration gate in the
next slice. The CLI does not dispatch isolated tasks yet, and real provider
adapters still reject linked Git roots pending the native safety smoke.

## Slice 4 evidence and limit

`prepareIntegration` validates clean worker commits, task scopes and passing
worker evidence, then cherry-picks in plan order inside a separate Flow worktree.
It runs the approved process checks there and saves a checkpoint after each
integration commit and check. `fastForwardIntegration` verifies the ready
checkpoint, feature branch, HEAD, clean state and path collisions before asking
Git for a fast-forward. A saved ready checkpoint can reconcile a fast-forward
that happened before its completion write. A saved integrating checkpoint can
reconcile one cherry-pick that happened before its write. Failures retain the
integration worktree and leave the feature branch unchanged when detected
before the fast-forward. Tests cover success, failed checks, moved HEAD, an
ignored local file collision and both crash windows with disposable repositories.

This gate is not wired to the CLI or the workflow state journal yet. The
checkpoint is written by a caller-supplied persistence port; the integration
tests use the atomic JSON store. The parallel dispatcher and native linked-root
provider checks remain in later M4 slices.

## Slice 5 evidence and limit

`runParallelWave` is an opt-in internal dispatcher. It selects a wave from one
running checkpoint, reserves its agent-call count before dispatch, creates up to
two separate Flow worktrees, runs fake workers concurrently, saves each result,
and hands verified commits to the slice 4 integration gate. The completed wave
updates workflow state with one `integrate-wave` event, so the state journal can
record it atomically. A saved integration checkpoint reconciles a fast-forward
that happened before the state write. A saved running worker is never called
again automatically: its worktree and reservation remain for inspection.

Disposable-repository tests cover two concurrent workers, dependency fallback to
one worker, a refused call budget, a scope failure and both recovery cases. The
CLI still runs sequential M3 builds. Native provider adapters still reject linked
Git roots, so live parallel write mode is not enabled. The next slice must verify
native hook denial and failure behavior in disposable projects before changing
that gate. These Windows fake-provider tests do not establish native provider or
Ubuntu behavior.

## Slice 6 evidence and limit

The M4 smoke harness creates disposable linked worktrees and reserves one bounded
live call per provider/case. It stores sanitized marker and hook-audit summaries
only. Its pure decision function requires observed hook denial, observed hook
failure behavior, and both inside and outside write attempts in a linked worktree
for each provider. Missing observations fail closed. See
`docs/m4-native-smoke.md` for the six-call result and no-model probes.

The first Claude run passed the tested linked-worktree gate. Codex's three model turns exited
before any hook event, despite a trusted native hook listing and passing
standalone sandbox probes. A fresh diagnostic turn reported a revoked refresh
token in the dedicated M0 profile; the user must reauthenticate with Codex CLI.
That first combined gate was false. Those six reserved cases were not retried.
After provider-owned reauthentication, a fresh Codex run passed all three
cases and the combined gate. The adapters now inspect the primary checkout's
provider configuration metadata for linked roots. The CLI enables parallel
build only with `--parallel 2`; its adapter probe and per-worktree native
readiness checks remain active. Disposable live Flow builds passed with each
provider, and a two-task Codex wave integrated in plan order and passed final
verification. See `docs/m4-native-smoke.md` for exact evidence and limits.
