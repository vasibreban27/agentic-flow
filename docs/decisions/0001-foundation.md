# ADR 0001: A narrow, deterministic M0/M1 foundation

Status: accepted for the foundation. Date: 2026-11-29.

## Context

The greenfield toolkit needs portable provider boundaries without growing a
framework before a single validated plan/approval round trip exists. The supplied
specification is `docs/AGENTIC_FLOW_MVP.md`; preserve its staged filename.

## Decisions

1. Use one strict TypeScript ESM package, Node 22, Zod and Node built-ins. Keep
   ESLint, TypeScript and Vitest as development tools. No Commander dependency is
   needed for five commands. Lock dependencies; disable lifecycle scripts.
2. Separate structural schemas from semantic/ancestor-path validation. Generate
   JSON Schema from Zod, with cross-provider compatibility explicitly unverified.
3. Use scripted fake output only in M1. Require `--provider fake` so a demo cannot
   be mistaken for real planning. Do not register real adapters or launch models.
4. Store immutable-by-convention plan files separately from mutable draft/approval
   state. Bind full configuration, plan and base commit, favoring conservative
   invalidation over a fragile list of security-critical fields.
5. Embed approval in the atomic state record. Serialize mutations with an exclusive
   short-lived lock. Fail closed on incomplete drafts and stale locks; defer
   automatic reconciliation until the workflow/resume milestone.
6. Ignore `.flow` artifacts using a self-ignoring file inside that directory,
   preserving the project's existing `.gitignore` and instruction files.
7. Reject all symlinks and portable path ambiguities. Do not implement sensitive
   task exceptions before policy/integration enforcement exists.
8. Keep WSL2/Linux as the first intended provider runtime. Test deterministic
   foundation behavior on native Windows, but label its process-tree termination
   and all provider security prerequisites unverified.

## Consequences

The interfaces are extensible without fake workflow modules or speculative plugin
systems. Users can inspect reproducible artifacts and explicit approval bindings.
Conservative path rules may reject legitimate repositories; policy expansion needs
tests and an explicit decision. A lock or incomplete draft may require manual
inspection. Atomic replacement is not a promise of universal crash durability.
Local hashes do not defend against an attacker editing both plan and approval.

No real provider writes, paid calls, hooks, scheduler or worktree integration are
enabled. M0 can document installation/flags/limitations; its live gate stays open
until approved disposable smoke tests establish actual enforcement.

## Tooling observation

npm 10.9.2 hit an internal `edgesOut` error resolving broad Vitest dependency
ranges. Exact direct versions resolved successfully. npm marked the original
ESLint 9 baseline unsupported; ESLint 10.16.0 and typescript-eslint 8.74.0 were
selected after checking their published Node/peer requirements. Keep the lockfile
as the reproducible dependency source rather than relying on future range resolution.
