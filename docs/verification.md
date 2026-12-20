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
limitations documented. **M0 and M1 gates passed.** At that gate, M2 was prepared
but not implemented and native execution was limited to the opt-in M0 harness.
This is not P0 release acceptance or a general security certification.

## M2 verification — 2026-12-04

**M2 deterministic exit gate passed. No live calls or dependency installations.**

| Check | Result |
| --- | --- |
| Windows `npm run check` | lint/typecheck/build pass; 176 tests pass, 3 POSIX-only skips |
| WSL/Linux `npm run check` | lint/typecheck/build pass; all 179 tests pass |
| `npm run schemas` + schema diff | pass; no generated contract changes |
| Provider-neutral core imports | no real-adapter imports; existing protected provider-config paths retained |
| Synthetic Claude/Codex results | locally validated plan, task and review outputs through `executeValidated` |
| Native Claude no-model probe | ready on pinned WSL baseline; no hook readiness claim |
| Native Codex profile probe | blocked, as intended: existing M0 account `config.toml` is unsupported |
| Independent native Codex hooks/list check | reviewed native hash enabled/trusted; bounded RPC completes and server group terminates |

New tests cover stderr warnings, malformed/truncated JSON, missing terminal events,
duplicate cumulative usage, unknown events/counters, native errors with exit zero,
auth/rate/permission mapping, output caps, cancellation/deadlines, unverified cleanup,
strict argument/tool choices, changed/untrusted native hooks, preserved settings,
aliased account paths, schema-file cleanup and rejected malformed neutral envelopes.
A disposable Node provider shim exercises the real stdin/process boundary on Linux.
Windows skips that shim and the two existing POSIX process-group tests.

All native checks in M2 are version/help, local sandbox prerequisites or hook
metadata RPC; none sends a model turn. M0's 16-call ledger and evidence are unchanged.
Tests use no real auth data, account entitlement or network response as a fixture.
Full native acceptance of plan/task/review schemas, the exact new profiles and
managed/MCP configurations remain unverified. These limitations are explicit in
`docs/provider-compatibility.md`; native hook failures still fail open.

Real adapters are library modules only. The CLI remains fake-only and its existing
plan/approval/status round trip passes through the shared local validation boundary.
No workflow, scheduler, worktree, resume or integration engine was implemented.
M3 remains the next milestone and has not started.

## M3 verification — 2026-12-20

The statements above are historical M0–M2 checkpoints. At the M3 exit gate,
`npm run check` passed on native Windows (530 passed, 3 POSIX-only tests skipped)
and Ubuntu 24.04.3 on WSL2 (all 533 passed). Ubuntu used a temporary copy of the
current sources and existing Linux dependencies whose `package-lock.json` exactly
matched the checkout. The Windows `node_modules` could not run Vitest in WSL
because its optional Linux Rollup binary was absent; no dependency was installed
or project configuration changed. Contracts were unchanged, so `npm run schemas`
was not required for this slice.

The separately approved live smoke also completed the sequential workflow in
both provider directions and exercised resume after a verified checkpoint. See
`docs/provider-compatibility.md` for exact calls, versions, evidence and limits.
