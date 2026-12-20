# M3 handoff: sequential workflow

Status: complete on 2026-12-20 for the pinned WSL2 host and the deterministic
Windows/Linux suite. ADR 0004 accepted; M4 is now scoped in `AGENTS.md` and
`docs/m4-plan.md`. See `docs/provider-compatibility.md` for live evidence and limits, and
`docs/m3-manual-test.md` for a disposable manual walkthrough.
Source of scope: specification sections 5, 7–11 and the M3 roadmap row, plus
ADR 0004 (task kinds, evidence types, profile packs).
Read this file plus the current contracts instead of the whole specification.

## Exit gate

One small reviewed task runs end to end with either provider, sequentially, in a
disposable repository: `plan → approve → build → verify → status`, interrupted and
resumed once from a checkpoint without repeating verified work. Every pass/fail
decision comes from deterministic evidence, never from a worker's report.
`npm run check` passes on Ubuntu and Windows; live provider runs are separately
approved and recorded in `docs/provider-compatibility.md`.

## Before slice 1

1. Accept or amend ADR 0004 and settle its open questions. Proposed defaults:
   - `spike`/`ops` reports go to the single path in the task's `owns`; the
     planner suggests `docs/`, and approval reviews it like any other path.
   - `metric` compares against a fixed approved threshold only. Baseline-relative
     comparison waits for real experiment use.
   - First packs (M5 or P1, not M3): `node`, `python`, `docs`.
2. Change the scope line in `AGENTS.md` to M3. That change is the start signal.

## Boundaries

In M3: workflow state machine, check execution and evidence, sequential build in
the user's feature-branch checkout, minimal scope check, Flow-owned commits,
role/skill bundles, discovery profile, context composer, real `plan`, `resume`.

Not in M3: worktrees, parallel tasks, the integration branch (all M4); native hook
installation (M4); MCP, usage summary, release packaging (M5); profile packs,
`flow new`, multi-repository plans (later ADRs). No automatic install, push,
merge or provider switching.

Adapters still block linked Git roots (ADR 0003), so M3 builds in the primary
checkout. That is why the minimal scope check below is in M3, not left to M4.

## Contracts and files

| Change when first required by a test | Purpose |
| --- | --- |
| `src/core/contracts/schemas.ts` | v2 plan/config: `kind`, `evidence`, state statuses, evidence records, journal events |
| `src/core/policy/validate.ts` | kind/role/evidence table from ADR 0004, `manual` without process fields |
| `src/core/workflow/` | explicit transition table and guard functions; no I/O |
| `src/core/context/` | task bundle composition, redaction, size estimate |
| `src/core/discovery/` | bounded manifest/instruction scan → project profile |
| `src/infrastructure/git/` | status, diff, staged/untracked/deleted paths, commit of explicit paths |
| `src/infrastructure/checks/` (or inside `process/`) | run approved check definitions, read bounded metric files |
| `src/cli/app.ts` | `build`, `verify`, `attest`, `resume`; real adapters behind `--provider` |
| `agents/`, `skills/` | five role prompts and seven `SKILL.md` files from the specification |
| `tests/` | one test file per slice, fake adapter and `fixtureRepo` only |

No new runtime dependency. Contracts change once, in slice 1; regenerate
`schemas/` in the same PR.

## Slices (one PR each, in order)

1. **Contracts v2.** `schemaVersion: 2` for plan and config, task `kind`, check
   `evidence` (`exit-code`, `metric`, `manual`), state statuses from the
   specification diagram, evidence and attestation records. v1 records fail closed
   with a clear message. Tests: every invalid kind/role/evidence combination,
   metric paths, version rejection.
2. **Checks and evidence.** Run approved checks through `runProcess` (shell-free,
   bounded, timeout, minimal environment); evaluate `exit-code` and `metric`;
   `flow attest <plan> <check>` records a `manual` attestation bound to plan hash
   and HEAD. Tests: pass, fail, timeout, missing/oversized/symlinked metric file,
   attestation invalidated by a new commit.
3. **Workflow state and journal.** Transition table
   `approved → running → built → verifying → verified | blocked → complete`,
   validated before every atomic write; append-only `.flow/state/<id>.jsonl`
   journal; stop reasons `scope`, `decision`, `blocked`, `limit` mapped to
   transitions. Tests: every illegal transition, crash between Git and state write
   reconciled by expected commit.
4. **Sequential build.** `flow build <plan>` refuses a dirty tree, a protected
   branch (from config) or an unapproved/changed plan; takes the run lock; runs
   one eligible task at a time through `executeValidated`; then compares
   tracked, untracked, staged and deleted paths with `owns`. In scope: run the
   task's checks, stage exactly those paths, commit from Flow. Out of scope:
   status `blocked`, nothing staged or reverted, paths listed for the user.
   Tests use the fake adapter with scripted file changes.
5. **Roles, skills, discovery, context.** Role prompts and skills as packaged
   assets; discovery of manifests, CI files and instruction files (bounded,
   ignored directories skipped, cached by content hash); context bundle within
   `targetContextTokens`, required contract never truncated, secrets redacted.
   Tests: polyglot fixture, oversized optional material pruned first.
6. **Real planning and review.** `flow plan --provider claude|codex` sends the
   bundle with the v2 plan schema, validates locally, stores a draft. `flow verify`
   runs final checks and an optional read-only reviewer. Fake adapter remains the
   default in tests; real adapters are only constructed by the CLI.
7. **Status and resume.** `status` renders state and evidence without a model;
   `resume <plan> [--provider]` continues from the last checkpoint, skips verified
   tasks and refuses if HEAD moved unexpectedly.
8. **Live smoke (approval required).** In a disposable repository: Claude plans,
   Codex builds, Claude reviews; then the reverse. Record versions, platform,
   usage coverage and limitations. Stop and report any blocker instead of
   widening permissions.

## Working method

- One slice per agent session. Give the agent this file, ADR 0004, `AGENTS.md`
  and only the files the slice touches.
- Write the failing tests first, then the code. Run `npm run check`, and
  `npm run schemas` when contracts change.
- Small PR into `codex/foundation` with tests, known limitations and the next
  slice. Record any decision that changes this plan as an ADR.
- Estimate: 1–2 weeks of focused work. The specification's 4–6 hours is the
  optimistic lower bound.

## Risks to watch

- Scope check in the primary checkout cannot undo side effects outside Git;
  sandboxing stays the provider's job and is documented as such.
- Windows process cleanup remains unverified; a run whose cleanup is unverified
  ends `blocked` and keeps its changes for inspection.
- Real plan quality depends on the context bundle; measure tokens and accepted
  tasks in the live smoke rather than assuming savings.
