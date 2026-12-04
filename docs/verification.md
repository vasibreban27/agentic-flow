# M1 verification

Initial M1 snapshot below; current milestone closure is recorded in the M0 follow-up section.

Date: 2026-11-29. Host: Windows, Node 22.13.1, npm 10.9.2, Git 2.45.1.

| Check | Result |
| --- | --- |
| `npm ci --ignore-scripts --no-audit --no-fund` | Passed; clean lockfile install |
| `npm run check` | Lint, typecheck, tests and build passed |
| Vitest | 63 passed; 1 POSIX-only descendant test skipped on Windows |
| `npm run schemas` | Generated all 9 schema artifacts; drift assertions passed |
| Built CLI `--help` and `doctor` | Passed; provider flags advertised, security unverified |
| Disposable Git fixtures | Fake plan/draft/approval/status round trip passed |
| Staged whitespace check excluding the supplied specification | Passed; its original Markdown hard breaks were preserved |

The suite covers strict versions/fields, invalid report/usage, graph validation,
check definitions, protected/escaping/device/ADS paths, symlink/junction escapes,
approval content/config/HEAD binding, state replacement and partial-write residue,
lock contention/stale locks, non-overwriting init, fake failures/cancellation,
literal process arguments, environment filtering, output limits, timeouts/abort,
nonzero/missing processes and trusted PATH resolution.

The initial sandboxed security run could not create Windows junction fixtures
(`EPERM`). The complete suite passed outside that restriction with the real
junction assertions enabled. CI is configured for Ubuntu and Windows; neither
hosted CI run nor Linux execution was observed locally at commit time.

M1 exit gate: passed. M0 live gate: open; see [toolchain observations](m0-toolchain.md).
No paid calls, provider writes, hook installation or credential access occurred.
Future engine integration, real adapter behavior and sandbox enforcement remain
outside these test claims.

## M0 follow-up

`npm run check` now passes with 80 tests on Linux and 78 tests plus 2 POSIX skips
on Windows. Additional tests cover hook/evidence fixtures, setup integrity and
archive confinement, and fast-exit empty-stdin behavior. A clean Linux lockfile
install passed. Codex's standalone sandbox passed read-only, workspace-write and
sibling-denial probes without a model. See [M0 follow-up](m0-followup.md) for
authenticated gates. The initial run stopped after four calls. Native inspection
identified an enabled but untrusted hook; recording the prior review for the
unchanged fixture corrected denial. All six Codex recovery cases completed:
structured output, read-only, workspace and explicit denial passed; hook error
and malformed-output cases demonstrated fail-open behavior. Native-readiness and
session-budget regression tests are included. Ten of twelve approved calls were
used across those runs. The later authorized Claude continuation verified login
and passed structured-output and explicit hook-denial probes, consuming the final
two calls (12/12 total). Budget exhaustion rejects further dispatch without a model.
Those were the initial-budget results. On 2026-12-04, four additionally approved
Claude probes passed the tested read-only/workspace boundaries and demonstrated
fail-open error/malformed hooks. Exactly 16 of 16 cumulative approved calls were
used; the budget gate refused further dispatch before auth/reservation or a model.
All six planned scenarios have now been observed for both pinned providers, with
limitations documented. **M0 and M1 gates passed.** M2 is prepared in
`docs/m2-plan.md` but not implemented. Native provider execution is still limited
to the opt-in M0 harness; this is not P0 release acceptance or a general security certification.
