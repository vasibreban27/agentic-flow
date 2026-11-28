# M1 verification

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
