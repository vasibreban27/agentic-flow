# M0/M1 implementation brief

Source: [AGENTIC_FLOW_MVP.md](AGENTIC_FLOW_MVP.md). The requested `docs/MVP.md`
does not exist; preserve the supplied specification rather than rename staged work.

## Boundaries and steps

1. Inspect tool versions and local provider help; record evidence and blocked live gates.
2. Scaffold strict TypeScript/ESM, npm lockfile, lint, tests, build and CI.
3. Define Zod version-1 config, task/plan, report, usage and approval/state contracts.
   Generate JSON Schema from those contracts; semantic/filesystem checks stay local.
4. Implement shell-free, bounded process execution; deterministic fake adapter;
   atomic JSON persistence and a short exclusive mutation lock.
5. Implement `doctor`, `init`, fake-only `plan`, explicit `approve`, local `status`.
   Validate a fake plan -> persisted draft -> approved state round trip.
6. Verify contracts, path security, process lifecycle, persistence and CLI behavior.

No real adapters, build/verify/resume engine, scheduler, worktrees, hooks, MCP,
role/skill assets, discovery cache or telemetry pipeline in M1. The CLI's plan
command is a deterministic fixture demonstration, not a useful AI planner.

## Contracts and structure

- `src/core/contracts/`: strict data schemas and provider-neutral adapter interface.
  Plans contain base commit, owned/read-first paths, dependency/check IDs,
  acceptance criteria and structured decisions. Reports are claims, not proof.
- `src/core/policy/`: repository-relative paths and dependency/check validation.
- `src/core/state/`: draft/approved records and canonical hash binding.
- `src/adapters/fake/`: scripted outputs with no process or model invocation.
- `src/infrastructure/process/`: fixed executable plus argument array, minimal
  environment, bounded stdin/output, timeout/cancellation and explicit cleanup status.
- `src/infrastructure/filesystem/`: bounded JSON, atomic replacement and locking.
- `src/cli/`: composition root, Git identification, diagnostics and commands.
- `tests/`: contract, security and disposable-repository integration tests.
- `schemas/`: generated artifacts; Zod is the only authoring source.

## Risks and decisions

- Flags do not establish enforcement. Live provider compatibility, auth, usage,
  hook denial/failure and sandbox behavior require separately approved smoke tests.
- WSL2 exists on the host, but its usable Linux Node/provider toolchain is absent.
  Native Windows can exercise deterministic foundation tests; provider writes remain unavailable.
- No implicit commands or installations: default checks and MCP servers are empty.
- Approval binds canonical validated plan + full config + base commit. Config or
  HEAD changes invalidate it. It is a local integrity gate, not a signed attestation
  against an attacker who can edit all local state.
- Reject ambiguous/escaping/protected paths and resolve existing ancestors, even
  for new files. Local path checks cannot defeat concurrent hostile filesystem
  mutation; they do not replace a sandbox.
- Filesystem writes use private same-directory temporary files and rename, with
  a lock. Crash residue blocks mutation; recovery is explicit, not automatic.
- No license is selected on the owner's behalf and no initial commit is created:
  the repository already contains staged user work.

## Verification

Reject unknown schema fields/versions, duplicate task IDs, dependency cycles,
unknown checks, invalid enums/usage, traversal, absolute/protected/symlink paths.
Test approval tampering, changed config/HEAD, lock contention, interrupted writes,
non-overwriting initialization and malformed stored JSON. Exercise process spawn
failure, stdin/UTF-8, nonzero exits, bounded streams, timeout and abort, including
POSIX child groups where available. Run lint, typecheck, tests and build.

Dependency installation needs permission under specification section 17. Proposed
runtime dependency: Zod 4. Development tools: TypeScript 5.9, Node 22 types,
ESLint 10, typescript-eslint 8 and Vitest 4. Use an npm lockfile, no install scripts,
no automatic audit/fund requests, and no provider/model calls during tests.
