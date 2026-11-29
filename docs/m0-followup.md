# M0 setup and verification follow-up

Observed 2026-11-29 (Europe/Bucharest). Setup/offline checks are complete;
live provider gates remain blocked by Claude account access and Codex hook enforcement.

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
trust-bypass option was used. Claude native sandbox/hook behavior remains unverified. Bubblewrap
availability alone does not establish that Claude uses it.

## Test results and process correction

The clean Linux lockfile install passed in a Linux-filesystem source copy;
Windows dependencies were not reused. `npm run check` passes on both platforms:
**74 tests passed on Linux; 72 passed and 2 POSIX-only skipped on Windows**.
Lint, typecheck and build passed. Python setup integrity/extraction tests are
included in these totals; no new application dependency was introduced.

A repeated Linux run exposed an M1 stdin race: a zero-length stdin write could
produce EPIPE after a fast successful process exited. A 100-command probe observed
two false I/O failures. The runner now sends EOF without an empty write and ignores
only empty-payload EPIPE; real input errors still fail. The 100-process regression
and POSIX descendant cancellation pass. Integration tests allow 15 seconds for
aggregate filesystem/Git work under host load; process deadlines are unchanged.

## Remaining M0 gates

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
Claude's live cases and Codex's remaining hook cases stay unverified.
Absent markers without observed attempts are inconclusive. No Flow provider
execution or write integration is enabled. **M0 live gate is open; M2 is untouched.**
