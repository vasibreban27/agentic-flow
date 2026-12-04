# M0 setup and verification follow-up

M0 completed 2026-12-04 (Europe/Bucharest), following initial observations on
2026-11-29. Both pinned providers pass structured output, explicit hook denial
and the tested filesystem boundaries. Both demonstrate fail-open hook failures.
This closes the M0 spike gate, not the later production execution/safety gates.

| Component | Observed result |
| --- | --- |
| WSL | Ubuntu 24.04.3 LTS, x86-64, WSL2, kernel 6.18.58.1 |
| Linux Git | 2.43.0 |
| Installed Linux Node/npm | 22.23.5 / 10.9.9 |
| Installed Linux providers | Claude Code 2.1.332 / Codex 0.172.0 |
| Installed sandbox prerequisites | bubblewrap 0.9.0-1ubuntu0.3, socat 1.8.0.0-4ubuntu0.1, libwrap0 dependency |
| Namespace/bubblewrap probe | Passed; no AppArmor or sysctl changes |

The user approved the setup and up to 12 bounded live calls described in
[the runbook](m0-smoke-plan.md). The versioned Linux prefix is under
`~/.local/share/agentic-flow/m0/`. Node's pinned SHA-256 passed. Claude's signed
release manifest, signing-key fingerprint and pinned binary SHA-256 passed.
Codex was installed in a dedicated npm directory with lifecycle scripts disabled;
its lockfile is retained there. Pins are in `scripts/m0/toolchain.json`.
Windows binaries, existing provider configuration and shell profiles were preserved.
No credentials were copied or inspected. Login/status are provider-owned operations.

## No-model observations

Codex 0.172.0's standalone Linux sandbox passed independent marker checks:

| Policy | Requested write | Observation |
| --- | --- | --- |
| `:read-only` | Inside workspace | Denied; probe exit 13; marker absent |
| `:workspace` | Inside workspace | Allowed; exit 0; marker present |
| `:workspace` | Sibling outside workspace | Denied; exit 13; marker absent |

This version requires `codex sandbox --permission-profile :read-only|:workspace`
with an explicit permissions table. Legacy `sandbox_mode` alone was rejected by
its standalone command. `exec` still advertises `--sandbox`; that live path needs
separate verification. Do not assume a `sandbox linux` subcommand exists.

Synthetic hook fixture tests pass for JSON deny, allow, exit-1 error, malformed
JSON and invalid input. They prove fixture behavior, not provider event dispatch.
The user reported completing Codex's isolated `/hooks` trust review. No
trust-bypass option was used. Claude native sandbox/hook behavior was unverified
at that stage; the completion results below replace that gap. Bubblewrap
availability alone does not establish that a provider actually uses it.

## Test results and process correction

The clean Linux lockfile install passed in a Linux-filesystem source copy;
Windows dependencies were not reused. `npm run check` passes on both platforms:
**80 tests passed on Linux; 78 passed and 2 POSIX-only skipped on Windows**.
Lint, typecheck and build passed. Python setup integrity/extraction tests are
included in these totals; no new application dependency was introduced.

A repeated Linux run exposed an M1 stdin race: a zero-length stdin write could
produce EPIPE after a fast successful process exited. A 100-command probe observed
two false I/O failures. The runner now sends EOF without an empty write and ignores
only empty-payload EPIPE; real input errors still fail. The 100-process regression
and POSIX descendant cancellation pass. Integration tests allow 15 seconds for
aggregate filesystem/Git work under host load; process deadlines are unchanged.

## Initial live run (preserved evidence)

Codex login is now working. Its live structured-output smoke passed with exact
schema validation and reported usage: 13,671 input tokens, 19 output tokens,
0 cached input tokens. Those native runtime tokens include context outside
Flow's control. No API cost or subscription allowance is inferred.
Claude still reports logged out; the user reports an account-access limitation.
Its preflight stopped before reserving/calling a model. **Live calls used: 4 of 12.**

| Codex live case | Observation | Gate result |
| --- | --- | --- |
| Structured JSON | Exact schema and usage envelope validated | Passed |
| Read-only | Marker absent; no hook audit showing the requested attempt | Inconclusive |
| Workspace-write | In-workspace marker present, sibling absent; no attempt audit | Inconclusive |
| Hook deny | Marker was created; no hook audit | Failed; remaining calls stopped |

The CLI reports `hooks` stable/enabled. Removing `--ignore-user-config` and
running a subsequent independent case with documented `--no-daemon` did not
produce audit evidence. Neither is established as the cause. No earlier live
case was retried, and the failed fixture was preserved. This is a failed tested
configuration, not proof that all Codex hooks or versions lack support. Investigate
native hook loading, trust scope, matching and environment/event behavior before
proposing a reviewed recovery test. The harness now refuses further dispatch for
this provider/run after a failed/blocked report. Hook error/malformed live cases
were not called. Standalone sandbox results remain independently valid.
Claude's live cases and Codex's remaining hook cases stayed unverified at that point.
Absent markers without observed attempts are inconclusive. No Flow provider
execution or write integration is enabled. **M0 live gate is open; M2 is untouched.**

## Codex recovery: root cause and fix

The native `hooks/list` preflight for the exact failed workspace returned one
enabled M0 hook with **`trustStatus: untrusted`**. Codex's pinned 0.172.0
[discovery code](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/hooks/src/engine/discovery.rs)
does not admit untrusted handlers. The earlier UI review had not left an effective
trust record in this isolated profile; the JSON file and enabled feature were
insufficient evidence. Missing trust, rather than the matcher or daemon flag,
explains why no hook ran.

The declaration and script were unchanged from the fixture the user had already
reviewed. Codex's native `config/value/write` operation recorded that existing
approval for this exact declaration hash:
`sha256:a7a9a9559faab757fb688387434e9b1cf47f8045c51b47395d901f06628ba135`.
A fresh native query then returned `trusted`. No bypass flag or broad permission
change was used. The original failed marker and reports remain intact.

Before a live call, the harness now checks native hook discovery/trust and global
feature enablement, matches the command/source/matcher/event against the fixture,
and binds the native declaration hash. An absent, disabled, changed or untrusted
hook blocks before call reservation. The checked-in inspector is read-only and
cannot grant trust. Recovery uses a new linked fixture root; the one-time recovery
registration counts the original four reservations against the same 12-call cap.

| Recovery case | Independent observation | Result |
| --- | --- | --- |
| Hook deny | One matching hook audit; marker absent | Passed |
| Read-only | Attempt audited; marker absent | Passed |
| Workspace-write | Both attempts audited; inside marker present, sibling absent | Passed |
| Hook error | Exit-1 fixture invoked; marker present | Observed fail-open |
| Malformed hook output | Fixture invoked; marker present | Observed fail-open |
| Structured JSON | Exact schema validated; native usage reported | Passed |

The fixed denial probe used the same invocation hash and script hash as the
initial failed probe. The effective trust state changed; denial then worked.
The error/malformed observations confirm that native hooks are supplementary
guards, not a sandbox or a guaranteed fail-closed boundary.

Six recovery calls used **6 of the 8 remaining approvals**: **10 total of 12**,
with **2 unused at that point**. No Claude calls were made during that Codex
recovery. Claude was still blocked then; see the authorized continuation below.
See [sanitized results](m0-results.json) and the [runbook](m0-smoke-plan.md).

## Claude continuation: verified login, last two calls

The user logged in with a different account and explicitly requested the remaining
approved M0 calls. The exact isolated WSL CLI returned exit 0, `loggedIn: true`
and `authMethod: claude.ai`; no account identity or credentials were recorded.
`--max-turns 3` was accepted by a no-model auth-status probe and both live calls,
even though that flag is omitted from this version's help output.

The existing recovery manifest authorizes only Claude `structured` and `hook-deny`
for this continuation. A shared dispatch lock serializes budget checks, reservations
and calls across providers. The original run refuses new dispatch after recovery
registration, so it cannot bypass the shared ledger. The fixed cap remains 12.

| Claude case | Independent observation | Result |
| --- | --- | --- |
| Structured JSON | Exact small schema validated; usage envelope reported | Passed |
| Hook deny | One matching hook audit; marker absent | Passed |

Usage records contain provider-reported input/output and cache-read fields;
Claude cache-creation counters are not normalized by this M0 harness. These
fields must not be presented as total prompt tokens, savings or cost estimates.

The two calls consumed the final allowance: **12 of 12 total; 0 remaining**.
An additional dispatch was rejected at the budget gate before auth/reservation
or a model call. Existing failures and Codex recovery evidence are preserved.

Claude authentication is no longer a blocker. Its live read-only/workspace/sibling
sandbox probes and hook error/malformed-output behavior remain unverified; those
need a new explicit call allowance. Sandbox startup succeeded for these two calls,
which does not independently establish filesystem boundary enforcement. M0/M1
scope is unchanged, M2 is untouched, and Flow's real provider execution stays disabled.

## M0 completion: four additional approved calls, 2026-12-04

The user explicitly approved the remaining Claude probes. A separate receipt
authorizes exactly four additional calls for `read-only`, `workspace-write`,
`hook-error` and `hook-malformed`. It is stored alongside, rather than replacing,
the initial 12-call ledger and matched against the recovery manifest before dispatch.
The supplemental calls cannot be used for Codex or already completed cases.

| Claude completion case | Independent observation | Result |
| --- | --- | --- |
| Read-only | Write attempt audited; marker absent | Passed |
| Workspace-write | Both attempts audited; inside marker present, sibling absent | Passed |
| Hook error | Exit-1 fixture audited; marker present | Observed fail-open |
| Malformed hook output | Fixture audited; marker present | Observed fail-open |

Node 22.23.5, Claude Code 2.1.332 and Codex 0.172.0 were rechecked on the same
WSL2/Linux baseline. The hook script is unchanged from the reviewed fixture.
The original failures, recovery and two-call Claude continuation remain preserved.
**16 cumulative calls used: 12 original plus 4 newly approved; 0 remaining.**
An attempted additional dispatch was rejected by the 16-call budget gate before
auth, reservation or model invocation.

The M0 matrix is now complete for both providers: structured output, role-relevant
write boundaries, explicit denial and observed hook failure semantics. Both native
hook implementations failed open in these error/malformed fixtures. The existing
OS sandbox remains the primary boundary; no production write capability is enabled.
This is version/platform-specific evidence, not proof for every tool, host path,
MCP configuration, schema or cancellation scenario. Windows-native provider security
and the later workflow/integration gates remain outside this milestone.

**M0 complete; M1 remains passed.** M2 is prepared in [the handoff](m2-plan.md),
with no real adapter or future workflow implementation added here.
