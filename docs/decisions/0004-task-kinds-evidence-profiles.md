# ADR 0004: task kinds, evidence types and profile packs

Status: accepted 2026-12-09 for M3 (proposed the same day). Decisions settled
at acceptance are in the last section and take precedence over the text above them.

## Context

The specification promises technology independence (section 10), but the current
contracts assume one shape of work: a developer edits source files and a check
passes when its process exits with zero. That covers web backends and frontends.
It does not cover a research spike, an ML experiment judged by a metric,
infrastructure that must never be applied by an agent, firmware that needs a
human at a bench, or documentation.

Comparable toolkits (the team plugin in use at work and CuciCode) encode domain
knowledge as stack-specific agents (`backend-dev`, `frontend-dev`, `rust-dev`,
`migration-writer`). Every new stack adds agents, skills and rules. That grows
as stacks × roles and ties the knowledge to one provider's plugin format.

Across project types, the roles are mostly the same. What changes is what a task
produces, what proves it done, and which side effects are forbidden. M3
introduces the workflow, discovery and context engine, and its contracts are cheap
to change only before then.

## Decisions

### 1. Keep five generic roles; add no stack-specific roles

`planner`, `developer`, `reviewer`, `tester` and `security-auditor` stay the only
roles. Domain knowledge comes from profile packs (decision 4) and is added by the
context composer within the existing token budget. Core never names a language,
framework or tool.

### 2. Add a task `kind`

| Kind | Role | Agent access | Output | Required evidence |
| --- | --- | --- | --- | --- |
| `implement` | developer | workspace-write | changes in `owns` | at least one check |
| `spike` | planner | read-only | structured report; Flow writes it to the single owned Markdown path | reviewer or manual acceptance |
| `experiment` | developer | workspace-write | changes in `owns` plus a metrics file | at least one `metric` check, baseline recorded |
| `docs` | developer | workspace-write | changes in `owns` | a check or `manual` |
| `ops` | planner | read-only | proposed procedure; Flow writes it to the owned path | `manual` only; Flow never executes it |

The validator rejects a kind/role/evidence combination outside this table.
`ops` exists so infrastructure, deployment and data-fix work can be planned and
reviewed without granting any agent or check an external side effect.
`debug` and `refactor` remain plan shortcuts that produce `implement` tasks.

### 3. Generalize checks with an `evidence` type

A check keeps `executable`, `args`, `cwd` and `timeoutSeconds` and gains an
`evidence` object. Deterministic code evaluates every evidence type. No agent
reports a pass.

| Type | Passes when | Milestone |
| --- | --- | --- |
| `exit-code` | the process exits with zero | M3 |
| `metric` | the process exits with zero, and a bounded JSON file it wrote inside the workspace has a value at a JSON Pointer that meets a numeric comparison (`>=`, `<=`, `==`) | M3 |
| `manual` | a human records an attestation for each checklist item through the CLI; the attestation binds plan hash and current commit | M3 |
| `artifact` | a named path exists, stays within limits and optionally validates against a bundled JSON Schema | P1 |
| `snapshot` | output matches a committed golden file | P1 |

`manual` checks have no process fields. Attestations are stored in state, never
accepted from agent output, and a changed commit invalidates them. Metric files
follow the same path, size and symlink rules as owned paths. Thresholds are part
of the approved configuration, so changing one invalidates approval.

### 4. Profile packs as data

A pack is a bundled directory `profiles/<id>/` with a strict `profile.json` and
optional `skills/` and `review.md`:

- detectors: file globs and manifest keys, matched by discovery per module;
- suggested checks, with evidence: never active until the user approves them
  into `.flow/config.json` (for example through `flow init --profile <id>`);
- skill references loaded only for matching tasks;
- review rubric lines for the reviewer role;
- extra protected paths (packs may add protections, never remove core ones);
- allowed task kinds, used as a planning hint, not a permission.

Packs contain no executable code, hooks, MCP servers, install steps or network
access. Discovery may match several packs in a polyglot repository; with none,
the user's manual profile applies as the specification already describes.
Initial candidates: `node`, `python`, `python-data`, `jvm`, `rust`, `iac`,
`docs`. Each needs a fixture repository and tests before it ships.

### 5. Version the contracts

M3 introduces `schemaVersion: 2` for plan and configuration. Version 1 records
fail closed with a clear message. Only fake demonstration data exists, so no
migrator is written.

## Alternatives rejected

- Stack-specific roles: the multiplication described above, and knowledge locked
  in one provider's plugin format.
- Agent-proposed check commands or thresholds: contradicts section 7 (checks are
  user-approved definitions) and lets the worker define its own success.
- Executable pack plugins: reopens the supply-chain and sandbox questions the
  foundation deliberately avoided.

## Consequences

- One engine can plan and gate non-web work without new roles.
- The validator, scheduler and state machine gain kind-specific rules and the
  `attested` evidence state. These are additional M3 tests, not later rework.
- Pack quality now limits domain support; a weak pack degrades context, not
  safety, because gates stay in core.

## Out of scope

Greenfield bootstrap (`flow new`), workspace plans across several repositories,
user-installed or shared packs, exporting packs as native Claude Code or Codex
plugins, and integration with other toolkits' rule files. Each needs its own
ADR after M3 works end to end.

## Settled at acceptance

1. `evidence` is required on every check; there is no implicit `exit-code` default.
2. Plan tasks use only `planner`, `developer` and `tester`. `reviewer` and
   `security-auditor` run inside `verify`, not as plan tasks. `implement` accepts
   `developer` or `tester`; the other kinds use the role in decision 2's table.
3. `spike` and `ops` own exactly one Markdown path and need at least one check,
   all of type `manual`. The planner proposes the path (usually under `docs/`);
   approval reviews it like any owned path. Reviewer acceptance replaces this in
   the `verify` slice if it proves useful.
4. `metric` compares against a fixed approved threshold only. Baseline-relative
   comparison waits for real experiment use.
5. `flow init` writes one `manual` check, `human-review`, so a new configuration
   can validate a plan without approving any executable command.
6. Only changed contracts move to version 2: plan, configuration and state.
   Task and review reports and the approval record stay at version 1.
7. First packs, after M3: `node`, `python`, `docs`.
