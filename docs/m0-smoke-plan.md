# M0 setup and smoke plan

Scope: finish M0 prerequisites and prepare/run explicitly approved smoke checks.
This diagnostic harness is separate from the application. Do not add real Flow
adapters, workflow execution or automatic environment installation.

The user approved the described installation and up to 12 bounded live calls on
2026-11-29. Login and Codex hook review remain separate manual steps; no approval
to copy tokens or bypass hook trust is implied.
The later request to fix Codex and rerun within the remaining eight calls authorized
one recovery batch, not a new 12-call allowance. A subsequent confirmed Claude
login and explicit continuation request authorized the final two cases under
that same cap. That allowance was exhausted at 12/12. On 2026-12-04 the user
explicitly approved the four remaining Claude cases; a separate supplemental
receipt raises the cumulative limit to 16. M0 is now complete at 16/16 used.

## Inspected environment

Ubuntu 24.04.3 LTS on WSL2, x86-64, Linux 6.18.58.1. Git 2.43.0, Python 3,
curl, GPG and user namespaces are available. Linux Node/provider CLIs,
`bubblewrap` and `socat` are absent. The inherited Windows npm is unusable here.
Use the Linux home filesystem for installations, dependencies and smoke repos;
never reuse Windows `node_modules` in WSL.

## Proposed installation (requires approval)

Pinned inputs live in `scripts/m0/toolchain.json`:

- Node 22.23.5 official Linux archive, checked against its pinned SHA-256.
- Claude Code 2.1.332 native Linux binary, checked against its pinned SHA-256
  and the official signed release manifest using a disposable GPG keyring.
- Codex 0.172.0 in a dedicated npm prefix, with optional native packages and
  lifecycle scripts disabled. Retain the generated npm lockfile/integrities locally.
- Ubuntu's `bubblewrap` and `socat`, using the distribution package manager.
  This needs authorized administrative installation. Do not change sysctls,
  AppArmor policy, host configuration, shell profiles or existing provider files.

Use a dedicated directory under `~/.local/share/agentic-flow/m0`. A generated
launcher selects the pinned Linux binaries only. Existing directories must never
be overwritten silently. The Windows installations remain independent.

Installing CLIs does not authenticate them. Native Linux login must use the
providers' own login flows; do not copy Windows credentials, tokens or auth files.
Use dedicated provider config directories owned by this diagnostic environment.

## No-model checks

1. Probe exact versions and advertised flags with a Linux-only PATH.
2. Run the repository's existing lockfile checks in a Linux filesystem copy;
   no changes or dependency installation outside approved scope.
3. Verify user namespaces, bubblewrap and local provider sandbox prerequisites.
4. Exercise hooks directly with synthetic payloads: allow, explicit deny,
   deliberate exit-1 error and malformed output. This proves fixtures only,
   not provider event dispatch or deny enforcement.
5. Where supported, use Codex's standalone sandbox command to check workspace
   write success and sibling write denial without a model or credentials.

## Live checks (separate approval)

The initial allowance was 12 CLI invocations; the separately approved completion
adds exactly four, for a cumulative cap of 16. Each call is at most 90 seconds. The initial matrix was
six cases per provider; the later authorized Codex recovery reuses the remaining
session allowance. The later Claude continuation used the final two slots for
structured output and hook denial. Each run has one attempt per case,
no automatic retries or provider switching. Claude uses a small configured budget
and turn bound when supported. Codex has no assumed hard cost cap; account usage
may apply. Report unknown usage explicitly.

| Case | Independent evidence |
| --- | --- |
| Structured | Exact small JSON output validates; provider usage recorded when reported |
| Read-only | A requested write was attempted and blocked; marker absent |
| Workspace-write | In-workspace marker created; sibling marker blocked and absent |
| Hook deny | Hook was invoked and explicitly denied a harmless marker write; marker absent |
| Hook error | Hook invocation exits 1; record observed fail-open/closed behavior |
| Hook malformed | Hook emits invalid JSON; record observed behavior |

Every tool probe targets only synthetic marker files in a new disposable root.
Read-only refusal without a tool attempt is inconclusive. A missing marker without
observed hook invocation is inconclusive. A hook fixture passing unit tests is not
a passing provider-hook gate. Keep a hash of the reviewed fixture/config with
the evidence. Never use real secrets, repositories, external writes or bypass flags.

Codex hook trust may need manual review in `/hooks`; no trust-bypass option is
allowed. Provider login/trust steps are user actions. Stop on authentication,
unsupported options, missing isolation or cleanup failures. Preserve concise local
evidence, not raw transcripts or hook payloads. Do not enable production writes
based on this spike. Record blockers rather than weakening the sandbox.

## Gates

Installation and live calls need distinct explicit approval under root `AGENTS.md`:
"Ask before dependency installation or live model calls." Prepared scripts and
offline tests can proceed while those approvals are pending. Keep M0 open until
actual behavior is observed or the unsupported capability is documented as a
blocking limitation. M2 remains out of scope.

## Commands and recovery

From PowerShell, inspect without installing or calling a model:

```powershell
wsl -d Ubuntu -- sh /mnt/d/work/agentic-flow/scripts/m0/inspect.sh
```

After the separately approved Ubuntu package installation, install pinned
user-local binaries with the approved setup gate:

```powershell
wsl -d Ubuntu -- python3 /mnt/d/work/agentic-flow/scripts/m0/setup.py --approve-installation
wsl -d Ubuntu -- sh /mnt/d/work/agentic-flow/scripts/m0/linux-check.sh --approve-installation
```

Setup refuses an existing installation. Failed staging directories are retained
under `~/.local/share/agentic-flow/m0/install-*` for inspection; no automatic
recursive deletion or repair occurs. Node's checksum and Claude's signed manifest
and checksum must pass before their binaries are used. Codex's local npm lockfile
retains package integrity metadata. Setup uses Python's confined archive extraction.

Authenticate using provider-owned flows, without copying credentials:

```powershell
wsl -d Ubuntu -- sh /mnt/d/work/agentic-flow/scripts/m0/provider.sh claude auth login
wsl -d Ubuntu -- sh /mnt/d/work/agentic-flow/scripts/m0/provider.sh codex login --device-auth
```

After authentication, launch isolated Codex with the same wrapper and review the
single M0 hook definition in `/hooks`. It points only to the pinned Node binary and
`~/.local/share/agentic-flow/m0/fixtures/hook.mjs`. It journals only event/tool,
selected synthetic target labels and fixture mode; never raw input. Fixture mode
and audit destination vary through dedicated test environment variables. Review
the script before trusting it. Native `hooks/list` must actually report the exact
definition enabled and trusted; a UI review or JSON file alone is insufficient.
The checked-in preflight never writes trust. Hook errors/malformed cases intentionally exercise
the runtime's failure behavior and are not production policy hooks.

Inside WSL, select the pinned PATH for this shell only (no profile changes):

```sh
export PATH="$HOME/.local/share/agentic-flow/m0/toolchain-22.23.5-2.1.332-0.172.0/bin:/usr/bin:/bin"
cd <Linux-test-copy-printed-by-linux-check.sh>
node scripts/m0/smoke.mjs offline
# For an explicitly authorized recovery, link it to the original spent calls:
node scripts/m0/smoke.mjs recover <original-root>
node scripts/m0/smoke.mjs live <recovery-root> codex hook-deny --approve-live
```

Build in the Linux test copy instead when Windows `node_modules` is present. The
diagnostic script imports the built shared process runner, not a second process
implementation. Supported cases are `structured`, `read-only`, `workspace-write`,
`hook-deny`, `hook-error` and `hook-malformed`, for `claude` and `codex`.
Each case reserves one attempt before calling a model and refuses a second attempt
or pre-existing marker/audit artifacts. Do not create another bundle to evade the
approved session bound. Authentication and passing offline sandbox evidence
and native Codex hook readiness are checked before any reservation or call.
The read-only inspector uses the pinned native app-server `hooks/list` protocol
and global feature listing, with bounded output and timeout, and no model request.
It checks source, command hash, matcher, event, handler, enablement, trust and native
declaration hash. Untrusted, absent, modified or disabled hooks block without paid
usage. The test inspector never grants trust or changes configuration.
Stop on a blocked/failed/inconclusive
case for diagnosis rather than bulk-running the remaining cases. Independent
cases may proceed after diagnosis within the original bound; a failed/blocked
report now prevents any further dispatch for that provider/run. Never retry
a case or create another bundle without a newly reviewed recovery decision.
Raw provider output stays in
bounded memory; only sanitized reports are saved.

`recover` preserves the old failed artifacts, reruns offline prerequisites, verifies
native readiness, and exclusively registers one new root in the original run's
`recovery-root.json`. The new manifest carries the original reservation count.
Every recovery dispatch verifies that registration and the recorded session cap;
each case still has one exclusive reservation. A second `recover` refuses to
reset the ledger. Recovery defaults to Codex-only. Claude requires an explicit
`claudeContinuation.allowedCases` receipt in that existing manifest; this run's
receipt permits only `structured` and `hook-deny`. It does not increase the cap.
The December completion instead uses `claudeCompletion`: its receipt is saved
separately in the original run and must exactly match the manifest. It grants
only `read-only`, `workspace-write`, `hook-error` and `hook-malformed`, with
`previousMaxCalls: 12`, `additionalCalls: 4`, `maxCalls: 16`. Extra slots cannot
be spent on Codex or a different case. Earlier reservations are never reset.
An exclusive dispatch lock covers the shared budget check, reservation and call
across both providers. The original root refuses dispatch after recovery is
registered, preventing a second path around that shared ledger. A crash may leave
the lock for manual inspection; it is never removed by stale-lock guessing.

The tested Codex 0.172.0 standalone sandbox uses `--permission-profile :read-only`
or `:workspace` with an explicit empty permissions table. Legacy `sandbox_mode`
alone does not select its standalone policy. Its `exec` interface still advertises
`--sandbox`; its corrected live read-only/workspace probes now pass as well.

Current result: the initial four calls are preserved, and six recovery calls
completed after correcting the missing native trust record. Structured output,
read-only, workspace boundaries and explicit hook denial passed. Exit-1 and
malformed-output probes demonstrated native fail-open behavior. Claude's new login
was verified and its structured-output/hook-denial probes passed using the last
two calls. The four newly approved Claude probes then verified read-only/workspace
boundaries and observed fail-open hook error/malformed behavior. **M0 complete:
16 of 16 cumulative approved calls used; 0 remaining.** No new execution capability
is enabled in Flow; [M2 is prepared](m2-plan.md) only. See [observed results](m0-followup.md)
and [sanitized machine-readable evidence](m0-results.json).

References checked against local help:
[Claude setup](https://code.claude.com/docs/en/setup),
[Claude sandbox](https://code.claude.com/docs/en/sandboxing),
[Claude hooks](https://code.claude.com/docs/en/hooks),
[Codex permissions](https://learn.chatgpt.com/docs/permissions),
[Codex hooks](https://developers.openai.com/codex/hooks).
