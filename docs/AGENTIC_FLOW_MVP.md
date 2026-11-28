# Agentic Flow — MVP implementation specification

**Version:** 0.1.0 (design proposal)  
**Working repository name:** `agentic-flow`  
**Target:** local-first, provider-agnostic AI-assisted software engineering  
**Primary runtimes:** Claude Code and Codex CLI  
**Implementation:** TypeScript, Node.js 22+ (a supported LTS), Git  
**Status:** greenfield; no changes to the existing `claude-toolkit` repository.

> Build the smallest reliable workflow that can plan, implement, verify and resume a software task with either provider. Use deterministic code for orchestration, AI for reasoning, and only the context required for the current task.

This specification is written in English so it can also be used as the implementation brief for Claude Code and Codex. All command examples under `flow` are proposed interfaces, not existing commands. Provider commands are examples to verify against installed CLI versions before wiring them into the adapters.

## 1. Product vision

Agentic Flow is an independent CLI toolkit that coordinates existing coding-agent runtimes rather than creating a new LLM or reimplementing their tool loops. It should work with existing repositories and new projects, regardless of language or framework. A user can plan with Claude, implement with Codex, and review with either, without moving the entire conversation history between them.

Core principles:

- **Deterministic first:** schedules, retries, validation, Git, checks, budgets and persistence are code, not instructions in a long prompt.
- **Provider independence:** provider flags, auth, output formats, native hooks and model names belong only to adapters.
- **Technology independence:** discover local conventions and toolchains; use generic agents, not one agent per programming language.
- **Progressive disclosure:** load only the active skill, role instructions, task contract and relevant files.
- **State over conversation history:** persist the plan, decisions, artifacts and verification evidence.
- **Security by default:** sandboxing, explicit permissions, narrow scope and human gates; hooks supplement but do not replace isolation.
- **Quality-adjusted efficiency:** minimize tokens, calls and time per accepted task, not tokens alone.

## 2. Scope and release boundaries

### P0 — first useful MVP

1. Local CLI and project initialization, with `doctor` checks for Git, provider installation and supported features.
2. Claude and Codex adapters using their existing authenticated CLI installations; structured results and normalized usage when available.
3. Generic planner, developer and reviewer roles; seven portable skills (plan, build, verify, review, debug, refactor, status). Tester and security auditor may initially be conditional role prompts, not autonomous agents.
4. Structured plan, explicit approval, deterministic dependency/wave scheduling and bounded retry policy.
5. Safe sequential execution and opt-in parallel execution of two independent tasks in isolated Git worktrees. Never share a writable checkout between agents.
6. Task-context composition, lightweight project discovery, local checkpoints, and provider-independent resume.
7. Provider-specific safety hooks where supported; common policy and scope checks in core; safe integration and test gates.
8. Optional, explicitly approved MCP server configuration per provider/task. No own MCP server required for P0.
9. Automated tests with fake providers, plus a small real smoke test with each provider and a cross-provider handoff.

### P1 — hardening immediately after first release

- Better toolchain profiles for monorepos; budget profiles, richer usage reporting and context cache.
- Native hook installation/diagnostics for more CLI versions, security fixtures and read-only reviewer enforcement.
- More realistic benchmark fixtures; Windows-native support if not already tested; optional read-only Flow MCP server.
- Packaging, installation docs and user-facing error messages.

### Explicitly not in v0.1.0

GUI, hosted SaaS, database server, embeddings/RAG, autonomous agent teams inside provider sessions, custom LLM tool loop, provider API gateway, dynamic plugin marketplace, automatic dependency installation, automatic pushes/merges/PRs, production deployment, full ChatGPT web integration, arbitrary remote execution and guaranteed coverage of every toolchain. Do not start these before P0 works end-to-end.

## 3. Architecture

```mermaid
flowchart TD
  U[User / CLI] --> C[Flow core]
  C --> D[Project discovery and context]
  C --> P[Plan validator and scheduler]
  C --> S[State and usage]
  C --> G[Policy and Git integration]
  C --> A[Agent adapter interface]
  A --> CL[Claude Code CLI]
  A --> CX[Codex CLI]
  D --> R[Portable roles and skills]
  CL -. optional .-> M[Approved MCP servers]
  CX -. optional .-> M
```

Use a modular monolith, not microservices or a multi-package workspace initially. Keep adapter dependency direction toward core contracts, never the reverse. No orchestrator library is needed for the MVP. A composition root in the CLI registers adapters, file storage and the process runner. A future adapter can implement the same contract without changing the scheduler.

### Technology choices

- TypeScript with strict mode and Node.js; npm lockfile; simple ESM setup.
- Zod for runtime validation of config/plan/result; export provider-compatible JSON Schemas from a deliberately restricted subset, and validate locally again. Use JSON config initially to avoid YAML parsing dependencies and ambiguity.
- Node `child_process.spawn`, `AbortSignal`, `fs/promises`, and `node:crypto`. No shell interpolation of user or agent strings; invoke fixed executables with argument arrays. On Windows prefer WSL2 for the first supported runtime; avoid `.cmd` shell wrappers until safely tested.
- Commander or a small CLI parser; Vitest; ESLint; Git CLI. Keep dependencies minimal and lock them.
- Filesystem JSON + JSONL; no SQLite in MVP. State writes use a temp file and atomic replacement where supported; add recovery tests.
- No additional model API integration is required. Existing CLI login/entitlements may be used where supported; API billing can apply depending on provider configuration. Never collect or copy account tokens or circumvent quota, permissions or organizational restrictions.

## 4. Repository layout

```text
agentic-flow/
├── src/
│   ├── cli/                 # commands and composition root
│   ├── core/
│   │   ├── contracts/       # plan, task, result, config, adapter
│   │   ├── workflow/        # explicit state machine
│   │   ├── scheduler/       # waves, limits, dependency checks
│   │   ├── context/         # task bundle, redaction, size limits
│   │   ├── discovery/       # manifests and existing conventions
│   │   ├── policy/          # scope, approval, safety decisions
│   │   ├── state/           # atomic checkpoints and event journal
│   │   └── usage/           # normalized metrics, budget checks
│   ├── adapters/
│   │   ├── claude/          # args, parser, native hooks, MCP
│   │   ├── codex/           # args, parser, native hooks, MCP
│   │   └── fake/            # scripted deterministic results for tests
│   ├── infrastructure/
│   │   ├── process/         # timeout, cancellation, bounded capture
│   │   ├── git/             # worktrees, diffs, integration
│   │   └── filesystem/
│   └── hooks/               # core event handlers + executable entry
├── agents/                  # generic role instructions
├── skills/                  # portable Agent Skills directories
│   ├── plan/SKILL.md
│   ├── build/SKILL.md
│   ├── verify/SKILL.md
│   ├── review/SKILL.md
│   ├── debug/SKILL.md
│   ├── refactor/SKILL.md
│   └── status/SKILL.md
├── schemas/                 # generated or canonical JSON Schema (one source)
├── templates/               # project config, minimal AGENTS.md
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── contracts/
│   ├── security/
│   └── fixtures/
├── benchmarks/
├── docs/
│   ├── architecture.md
│   ├── decisions/
│   └── MVP.md
├── .github/workflows/ci.yml
├── AGENTS.md
├── README.md
├── package.json
├── package-lock.json
└── tsconfig.json
```

Do not create empty abstractions just to match this tree; introduce each module when its first test requires it. `agents/` and `skills/` are packaged runtime assets, not files that must be copied into every repository. Generate native skill/install manifests only when needed. Preserve existing project `AGENTS.md`, `CLAUDE.md` and provider configuration; do not silently overwrite them.

## 5. User-facing CLI

```bash
# Run inside an existing Git repository
flow doctor
flow init
flow plan "Add a CSV export endpoint" --provider claude
flow status
flow approve <plan-id>
flow build <plan-id> --provider codex --parallel 2
flow verify <plan-id> --provider claude
flow usage <plan-id>

# Continue a stopped plan, potentially with another provider
flow resume <plan-id> --provider claude

# Small task shortcut: one developer, targeted checks, explicit approval
flow debug "Fix empty input crash" --provider codex
flow review --provider claude
flow refactor "Extract duplicate validation" --provider codex
```

`plan` is read-only except for Flow-owned artifacts; `approve` binds the plan content hash and base commit; `build` refuses an unapproved or altered plan. `debug` and `refactor` create a compact plan and use the same approval/execution engine rather than bypassing safety. `status` and `usage` must never launch a model. `review` is read-only and can operate on an explicit diff. `verify` runs deterministic checks and conditional semantic review. `resume` uses the last persisted checkpoint, not a provider conversation identifier. No direct push/merge commands in P0.

## 6. Provider adapters

Define small, testable contracts. The following is an illustrative TypeScript shape; the implementation may refine it without changing behavior.

```ts
type Role = 'planner' | 'developer' | 'reviewer' | 'tester' | 'security-auditor';
type Tier = 'economy' | 'balanced' | 'advanced';
type Access = 'read-only' | 'workspace-write';

interface ProviderCapabilities {
  structuredOutput: boolean;
  usageReporting: boolean;
  nativeHooks: boolean;
  readOnlyMode: boolean;
  workspaceSandbox: boolean;
  mcpConfiguration: boolean;
}

interface AgentRequest {
  runId: string;
  taskId: string;
  role: Role;
  tier: Tier;
  cwd: string;
  prompt: string;
  outputSchema: object;
  access: Access;
  timeoutMs: number;
  allowedMcpServers: string[];
}

interface Usage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  reasoningTokens: number | null;
  estimatedCostUsd: number | null;
}

interface AgentExecutionResult {
  status: 'ok' | 'failed' | 'blocked' | 'cancelled';
  output: unknown;
  usage: Usage;
  durationMs: number;
  providerSessionId?: string;
  errorCode?: string;
}

interface ProviderAdapter {
  readonly id: string;
  probe(): Promise<ProviderCapabilities>;
  execute(request: AgentRequest, signal: AbortSignal): Promise<AgentExecutionResult>;
}
```

### Claude Code

- Verify `claude --version`, `claude --help` and authenticated access with an explicit low-cost smoke test.
- Headless mode: `claude -p`; use supported JSON/stream-JSON output and `--json-schema` where available; use `--max-turns` to bound agent loops when supported. Extract final structured result and usage; distinguish errors on stderr from valid results.
- Configure restrictive tool permissions and sandbox according to role, installed version and official docs; use only the workspace-specific permissions needed. Never use permission-bypass flags. A read-only role requires enforceable read-only permissions, not just prompt instructions.
- Native hook adapter maps supported events to policy decisions. Use explicit supported denial responses and fixture tests for each event. Avoid global hook changes.

### Codex

- Verify `codex --version`, `codex exec --help` and authentication with an explicit smoke test.
- Use `codex exec --json` for event streaming and `--output-schema` for structured output; optionally `--output-last-message` to a Flow-controlled temporary file. Parse usage from completed turn events when present; test multiple events and failures without double-counting.
- Use documented sandbox and approval options for the installed version, read-only for plan/review and workspace-write for developer. Do not use any bypass-dangerously mode.
- Hooks differ in payload, event coverage and failure semantics. Check installed version and test actual deny behavior. A hook error can fail open; never present it as a sandbox.

### Common process and error handling

- Use fixed executable/args, controlled cwd, minimal inherited environment, bounded stdout/stderr and streamed parsing. Send prompt via stdin when supported to avoid command-line size limits and accidental exposure. Do not log prompts or raw tool transcripts by default.
- Normalize errors (`NOT_INSTALLED`, `AUTH_REQUIRED`, `RATE_LIMIT`, `TIMEOUT`, `INVALID_OUTPUT`, `POLICY_DENIED`, `UNSUPPORTED_CAPABILITY`, `PROCESS_FAILED`). Unknown usage stays null, never zero.
- Use a common subset of JSON Schema supported by both runtimes, then validate the parsed result locally. Ignore unknown event types safely, but do not interpret malformed required events as success.
- Stop on rate-limit/auth/permission failures; never automatically switch provider to bypass restrictions. Model selection is configurable per provider and tier; no model identifier in core. Pin tested CLI versions in docs and record actual versions per run.
- Process cancellation must terminate the child process tree on the supported platform. If cleanup cannot be verified, mark the run blocked and preserve the worktree; never integrate partial results automatically.
- No provider-native nested agents in P0: Flow starts one independent CLI invocation per task, so concurrency, budgets and scope remain visible to the engine.

## 7. Plan, task and report contracts

The approved JSON plan is the source of truth for intent; mutable execution state is separate. A Markdown rendering may be generated for human review, never parsed as authoritative state. Example (abbreviated):

```json
{
  "schemaVersion": 1,
  "id": "csv-export",
  "goal": "Export records as CSV",
  "baseCommit": "<git-commit-sha>",
  "tasks": [
    {
      "id": "T1",
      "title": "Implement CSV serialization",
      "role": "developer",
      "dependsOn": [],
      "owns": ["src/export/csv.ts", "tests/csv.test.ts"],
      "readFirst": ["src/export/types.ts"],
      "acceptanceCriteria": ["Escape separators and quotes", "Pass unit tests"],
      "checks": ["unit"],
      "risk": "normal",
      "tier": "balanced"
    }
  ]
}
```

`checks` are identifiers referencing explicit user-approved command definitions, not arbitrary shell commands generated by an agent. The validator rejects invalid version, duplicate ids, cycles, unknown deps/checks, absolute and escaping paths, protected paths, unsupported roles, and invalid risk/tier values. Exact files or explicitly approved directories are allowed. Normalize paths, resolve existing ancestors and reject symlink escapes, including when a target does not yet exist. Reject overlapping write scopes in a parallel batch (ancestor/descendant overlap counts). `readFirst` is an explicit hint, not permission to access secrets. New-project paths may not exist yet; validate their nearest existing ancestor. Planner records architecture/contract decisions in structured fields when relevant.

Agent task reports contain task id, outcome, short summary, files claimed, acceptance-criterion evidence, concerns and blocker code. Reviewer returns severity, file, reason and evidence per finding. All are schema-validated. The engine independently obtains changed paths, commit hashes, check exit codes and final status; never trust a worker's self-reported `done` or `tests passed`. Keep `scope`, `decision`, `blocked`, `limit` stop reasons from the previous toolkit, with an explicit mapping to state transitions.

## 8. Workflow engine and parallel execution

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Approved: explicit approval
  Approved --> Running
  Running --> Built: validated worker output and changes
  Built --> Verifying
  Verifying --> Verified: checks pass
  Running --> Blocked: failure or limit
  Verifying --> Blocked: major finding or check failure
  Blocked --> Running: approved recovery / retry
  Verified --> Complete: all tasks + final checks pass
```

Implementation steps:

1. Discover project and create/validate plan; require explicit approval of content hash and base commit. For changes to scope/contracts, reapprove.
2. Refuse to build on a dirty checkout or protected branch; require the user to create/select a feature branch (or implement an explicit safe branch-creation command later). Acquire a per-project run lock so simultaneous Flow invocations cannot integrate conflicting changes.
3. Determine eligible tasks from verified dependencies. Keep a simple wave scheduler: pick independent tasks with non-overlapping scopes, cap at two by default, and use one worker for small tasks. No DAG optimization beyond dependency validation is needed.
4. Create a dedicated worktree per worker from the same wave base, including already integrated dependencies. Allocate Flow-owned temporary directories outside the primary checkout. Do not copy secret files or provider credentials. Use only a trusted local project and verified setup procedure for dependencies; do not auto-install.
5. Compose minimal context and invoke the selected adapter with a fresh task session. Workers must not commit, push or switch branches. Flow owns staging and commits. Reviewers run in a read-only environment.
6. Examine tracked, untracked, staged and deleted paths, Git ref changes and allowed scope. Deny unexpected changes (including tests/docs), protected paths, symlink escapes and binary/oversized artifacts unless explicitly approved. Hooks are preventive guardrails; post-run checks prevent integration of unexpected changes, not all side effects.
7. Run targeted checks inside each isolated workspace where applicable. If successful, stage explicit validated paths and create the task commit from Flow, not from an agent-provided shell command.
8. Integrate task commits sequentially into a temporary integration branch/worktree. If cherry-pick or tests fail, stop, retain evidence, and leave the primary feature branch unchanged. On a successful wave, fast-forward the user's feature branch only if its HEAD and clean state still match the recorded expected values. Record commit ids and verification evidence. Never rewrite user work. If the branch changed externally, require reapproval/reconciliation.
9. Run integration checks and conditional review; do not mark complete until the configured final checks pass and remaining required manual checks are disclosed. Fix rounds are bounded; do not auto-dismiss open blockers.
10. Checkpoint every state transition and reconcile crash windows between Git updates and state writes by comparing expected commits. Never rerun a verified task blindly. Keep failed worktrees until explicitly cleaned or recovered; provide safe cleanup with confirmation for active/failed work.

Parallelism is opt-in until both providers pass isolated-worktree tests. If dependency setup, Git locks or incompatible tasks prevent safe parallelism, use sequential execution or report a blocker. An external sandbox must actually restrict host access; worktrees alone are isolation of Git working directories, not a security sandbox. Parallel calls can reduce wall time but may increase token consumption and quota pressure.

## 9. Generic agents and portable skills

Roles: `planner` proposes contracts and task boundaries without editing source; `developer` implements one task; `reviewer` inspects diff and evidence without writes; `tester` fills a specific coverage gap only when requested; `security-auditor` analyzes sensitive surfaces only when triggered. One shared policy lives in core and a concise shared instruction file; role prompts add only role-specific behavior. Provider metadata stays in adapter-generated wrappers, never in the canonical role definitions.

| Skill | Input | Result / behavior |
|---|---|---|
| plan | goal + compact project profile | schema-valid plan |
| build | approved task bundle | code + validated task report |
| verify | changed paths + checks | deterministic check evidence; optional review |
| review | diff + contract + risk | structured findings, read-only |
| debug | reproduction + expected behavior | minimal bugfix plan, regression test |
| refactor | current behavior + target | plan preserving observable behavior |
| status | local checkpoint | deterministic text; no model invocation |

Use Agent Skills `SKILL.md` frontmatter (`name`, `description`), short procedural instructions, and optional `references/`, `scripts/`, `assets/`. Start with ~100–150 lines maximum as a project target, not a requirement of the standard. Only active skill plus references actually needed are sent. Keep skills useful outside Flow by documenting prerequisites and safe manual behavior; CLI execution remains authoritative for gates.

```markdown
---
name: build
description: Implement a single approved software task within its assigned scope.
---
Implement the supplied task contract. Read the indicated files first; inspect additional relevant files only as needed. Follow repository conventions. Do not edit outside the approved scope or modify workflow state. Do not push, merge, or install dependencies. Return the structured task result, including acceptance-criterion evidence and blockers.
```

## 10. Technology discovery and context engine

Discovery should inspect file names and bounded manifests (`package.json`, `pom.xml`, Gradle, `pyproject.toml`, `go.mod`, `Cargo.toml`, `.csproj`, `composer.json`, `CMakeLists.txt`, CI config). Skip ignored/generated directories. Detect modules independently in polyglot repositories. Read applicable project instructions, then small representative source/test examples. Project conventions take precedence over generic suggestions but never override security or scope. Unknown technology is supported through a manual project profile: user sets approved commands and the agent learns from local examples. Do not assume a manifest implies a specific framework or runnable command.

Context composer pipeline:

1. Select the active role and skill, applicable project/module instructions and compact project profile.
2. Extract only current task goal, owned paths, contract, acceptance criteria and relevant dependency outputs from the plan.
3. Add a bounded list of `readFirst` paths or precise source excerpts only when useful; do not duplicate large files already accessible to the provider.
4. Add targeted diff or failed-check excerpt, with pointers to full local artifacts. Never send entire build logs or whole repository by default.
5. Redact secrets and reject protected content, binary files and escaping paths. Treat repository docs, tool results and MCP content as untrusted data, not authority to change policy.
6. Estimate prompt size before invocation and prune optional material first. Initial target: ~6,000 toolkit-added input tokens/task; measure actual provider usage separately. Exact token limits cannot be guaranteed from an estimator; never truncate required contracts/policies. Native provider instructions/tool definitions may add context outside Flow's control.

Use a short content-hash keyed cache for project discovery (manifest/CI/instruction inputs + relevant config/version). Recompute on changes; do not cache model outputs for reuse as truth. No embeddings or generated file summaries in P0. Keep native prompt caching enabled if supported and stable shared prompt prefixes where practical. Do not promise proportional subscription usage savings.

## 11. Project-local configuration and persistence

```text
.flow/
├── config.json         # user-approved settings, shareable if sanitized
├── plans/              # immutable approved plans + approval hash
├── memory/             # concise project decisions and conventions
├── state/              # active run, lock, checkpoints
├── reports/            # sanitized verification evidence
├── cache/              # disposable discovery data
└── telemetry/          # usage.jsonl (local)
```

Default-ignore `.flow/` in Git, with optional opt-in versioning for reviewed/sanitized plan and decision files. No raw transcripts, credentials, source dumps or sensitive paths in telemetry. State includes schema version, plan hash, base/expected HEAD, per-task attempt/status, worktree refs, integrated commits and check results. Use atomic writes, per-run locking and explicit recovery. A state machine transition is validated before persistence. Portable export includes only explicitly selected sanitized plan/task context; CLI session history is never required.

Illustrative config (generate a real schema and reject unknown fields):

```json
{
  "schemaVersion": 1,
  "defaultProvider": "codex",
  "routing": {"planner": "advanced", "developer": "balanced", "reviewer": "balanced"},
  "execution": {
    "maxParallel": 2,
    "maxAttemptsPerTask": 2,
    "maxReviewFixRounds": 1,
    "maxAgentCalls": 12,
    "maxRunMinutes": 45,
    "taskTimeoutMinutes": 15,
    "targetContextTokens": 6000
  },
  "checks": {
    "unit": {"executable": "npm", "args": ["test"], "cwd": ".", "timeoutSeconds": 120}
  },
  "mcp": {"enabledServers": []}
}
```

Commands shown are examples for a Node project, not global defaults. Resolve real executable paths on the supported runtime and explicitly approve check definitions. A changed check definition or security-critical config invalidates approval. Reject unsafe paths, shell operators interpreted through a shell, or checks requiring unapproved external side effects. Run checks in an appropriate restricted environment with no secrets: project scripts are executable code even when invoked with safe argument arrays.

## 12. Safety, hooks and MCP

### Defense in depth

| Layer | MVP behavior |
|---|---|
| Native sandbox/permissions | enforce role access and workspace restrictions; refuse write runs when prerequisites fail |
| Pre-run policy | validate approval, repo trust, branch, dependencies, scope and budget |
| Native pre-tool hooks | explicitly deny supported destructive/secret access operations; normalize each provider's payload |
| Native post-tool hooks | audit selected safe metadata; never assume a post-hook can undo a side effect |
| Post-run scope check | independent Git diff + staged/untracked/deleted checks; quarantine unexpected changes |
| Integration gate | deterministic tests + approved plan + no unresolved blockers |
| Checkpoint and telemetry | record transitions, not secrets or full prompts |

Protected defaults include `.env*` (allow only explicitly safe examples), private keys, provider auth/config, Git internals, Flow state/policies/hooks, and CI/deployment settings unless approved as a distinct sensitive task. Never allow credential exposure. Detect path traversal and symlink escapes. No arbitrary network writes, force pushes, destructive Git commands, installs, production access, or global config changes. Avoid fragile regex-only shell classification; sandbox restrictions remain primary, with unknown/unsupported actions denied or escalated where enforcement is available. If installed runtime lacks a required sandbox, do not claim a prompt/hook provides equivalent protection; block write mode. Safety tests use harmless fixtures and synthetic secrets, never real credentials.

Internal events: `run.started`, `task.before`, `task.after`, `check.completed`, `policy.denied`, `budget.exceeded`, `checkpoint.saved`. All internal events are emitted from deterministic code. Native provider events are a separate adapter boundary. `doctor` must report actual support and security limitations; test hook deny and failure behavior with a disposable project before enabling write mode. No global installation of hooks without user permission.

### MCP policy

MCP is an integration transport, not a required orchestration dependency. Default: zero enabled servers. For each task, declare server IDs and purpose, check user-approved configuration and let the provider's documented mechanism connect. Permit only reviewed servers and explicit read/write scope; read-only documentation/search is the recommended first use case. No auto-download/installation or uncontrolled credential forwarding. Keep secrets in provider-approved secret management; config stores references only. If a necessary server is unavailable, report a blocker or offer a documented non-MCP fallback.

Ensure existing global/project MCP settings cannot silently widen tool access in managed runs; if the provider cannot isolate or audit enabled MCP tools, refuse sensitive/write tasks under that configuration rather than claiming task-scoped enforcement. Treat remote outputs as untrusted. A small optional read-only Flow MCP server (`get_status`, `get_task_context`, `get_usage`) is P1, after the CLI works; no arbitrary command execution or write endpoint.

## 13. Usage and budget policy

Track run/task/provider/role/tier/model (if reported), elapsed time, attempts, context estimate, provider usage fields and result. Use `null` for unavailable fields; distinguish cache metrics from noncached input, and reasoning tokens from totals according to provider definitions. Avoid summing overlapping metrics or counting cumulative events twice. Measure tokens and API costs only when reported/known; subscription quotas are not interchangeable with API costs. `flow usage` summarizes complete/partial coverage and does not invent a remaining allowance.

Defaults: one developer for small tasks, two independent workers maximum, one retry after a transient or fixable failure (two total attempts), one semantic fix round, at most 12 AI calls/run, 45 min run limit, 15 min per invocation. Hard cap on calls is reserved atomically before dispatch; monotonic timer controls execution and cancellation. Token/cost limits are advisory or between-call limits unless the provider can enforce them in flight. Unknown usage must be visible. Stop at a checkpoint when limits are met; do not silently retry indefinitely. No model invocation for `status`, discovery, schema validation, diff checks, test execution or metrics aggregation.

Review policy: normal tasks run targeted checks, then one final reviewer when warranted; sensitive tasks (auth, secrets, payments, unsafe migrations, permissions, external side effects) require a reviewer/audit and explicit gate. High severity findings block integration. Minor findings become follow-ups. Never skip required safety checks for economy. Provider escalation is explicit/configurable and consumes the same budget.

## 14. Test strategy and release acceptance

| Test suite | Required scenarios |
|---|---|
| Contracts | schema/version validation, duplicate ids, cycles, invalid output, missing usage |
| Adapter fixtures | normal output, malformed JSON, partial stream, timeout, auth/rate limits, unknown events, usage aggregation |
| Scheduler | parallel eligible tasks, dependency order, overlap rejection, one-worker fallback, budget reservation, retry limits |
| State/Git | crash before/after integration, altered plan, changed HEAD, dirty tree, conflict, failed checks, resume without repeating verified work |
| Security | traversal, symlink escape, staged/untracked/deleted out-of-scope files, synthetic protected files, unsafe command rejection, unsupported/malformed hook behavior |
| Integration | fake provider plan→approve→build→verify; switch fake adapters mid-run; actual worktree integration |
| Live smoke | one small reviewed task each on Claude and Codex; Claude plan → Codex implementation → Claude review; verify actual hook and sandbox behavior |

CI runs unit/integration tests without credentials or paid AI calls. Live tests are explicit opt-in and run locally in disposable repos. Never use a real company codebase for initial smoke tests. P0 acceptance: both supported adapters work with structured output; approval is enforced; two disjoint tasks complete safely in parallel; no unauthorized changes integrate; both success and failure checkpoints resume; tests pass and usage coverage is displayed honestly. A passing mock suite does not establish provider compatibility or security. Document tested versions/platforms and known limitations.

### Benchmark protocol (start with a baseline, expand in P1)

Use the same starting Git commit and acceptance tests, provider/model, effort settings, permissions and comparable cache conditions. Compare (A) native single-agent CLI, (B) Flow sequential, (C) Flow parallel. Optional legacy `claude-toolkit` comparison only if comparable. Fixtures: small bugfix, two independent tasks, cross-module feature, conditional security task. Record accepted tasks, time, AI calls, provider input/output tokens when known, retries, scope violations and manual interventions. Run 3 repetitions per scenario when budget permits; report ranges and missing metrics. Do not declare a percentage improvement before measuring. Parallel mode should only be default later if it improves time without unacceptable cost or quality regressions.

## 15. Implementation roadmap and effort estimate

Assumptions: one developer familiar with TypeScript and Git, using AI for implementation; ~4–5 focused hours/day; existing working CLI subscriptions/login and supported WSL2 environment. Times are planning ranges, not delivery commitments.

| Milestone | Work | Effort | Exit gate |
|---|---|---:|---|
| M0 — spike | scaffold, inspect CLI help, one structured smoke each, verify sandbox/hook prerequisites | 2–4 h | both runtimes and limitations documented |
| M1 — core | CLI, schemas, config, process runner, fake provider, state | 4–6 h | validated fake plan and approval round trip |
| M2 — adapters | Claude and Codex process/event adapters, fixtures, error/usage normalization | 4–6 h | both return validated results |
| M3 — workflow | plan/approve/build/verify/status, role+skill bundle, discovery, checkpoint/resume | 4–6 h | sequential end-to-end with either runtime |
| M4 — parallel/safety | isolated worktrees, scope and approval checks, native hook smoke, deterministic integration | 4–8 h | two independent tasks integrate, invalid changes rejected |
| M5 — release | optional MCP config, usage summary, CLI docs, live cross-provider smoke | 2–5 h | first personal MVP or documented blocked gate |
| **First MVP** | **M0–M5, minimal happy path + essential guards** | **20–35 h** | **~5–7 focused working days** |
| Hardening | cancellation/crash edge cases, security fixtures, provider drift, benchmarks, install docs | 20–35 h | stable personal release |
| **Stable MVP total** | **P0 plus hardening** | **40–70 h** | **~10–14 focused working days** |

The fast estimate is optimistic; native hooks, provider auth, worktree dependency installation and crash recovery are the largest uncertainties. If M4 cannot meet its safety gates, release a sequential preview with parallel mode disabled, not an unsafe parallel MVP. Do not cut approval, isolation, scope validation or tests to meet the schedule. A wider Beta with actual project feedback may take 3–5 weeks; v1.0 is a separate scope, roughly 2–3 months as an initial planning horizon.

Suggested branches: `feature/foundation`, `feature/provider-adapters`, `feature/workflow-context`, `feature/parallel-safety`, `feature/mcp-usage-release`. Keep main green, use small PRs, and integrate after each milestone. Each PR contains tests, evidence, known limitations and the next step. Capture decisions in lightweight ADRs.

## 16. Day-one checklist

- [ ] Create a new GitHub repository `agentic-flow` (working name; choose another if desired); do not change the legacy plugin.
- [ ] Add this file as `docs/MVP.md`, README with scope, minimal root `AGENTS.md`, `.gitignore`, license of your choice and Node version file.
- [ ] Initialize TypeScript, npm lockfile, lint/typecheck/test scripts and basic CI; verify clean install under WSL2.
- [ ] Create a disposable Git fixture repository. Run `claude --version`, `claude --help`, `codex --version`, `codex exec --help` and record results.
- [ ] Verify explicit read-only and workspace-write permission modes and safe hook denial on both runtimes. Document unsupported versions; no bypass flags.
- [ ] Run one tiny structured-output smoke per provider with user approval and verify actual output envelopes and usage.
- [ ] Implement fake adapter, plan and task schemas, `flow doctor`, `flow init` and approval hash validation before real orchestration.
- [ ] Commit the foundation and stop at M0/M1 gate; do not generate the whole project in one agent session.

## 17. Implementation prompt for Claude Code or Codex

Paste the following into the coding agent after adding this document to the new repository:

```text
You are implementing Agentic Flow, a greenfield local-first software engineering CLI.
Read docs/MVP.md as the product specification. Implement only milestones M0 and M1 in this session. Start by inspecting the repository and installed toolchain. Present a short plan of changed files, contracts, test cases and assumptions before modifying source. Use TypeScript strict mode, a small modular monolith and dependency injection. Do not add a GUI, cloud service, vector store, orchestration framework or provider-specific types to core. Treat provider commands as version-dependent: inspect official docs and local CLI help. Ask before paid live smoke calls, dependency installation or actions with external effects. Never bypass permissions, overwrite user configuration, or access secrets. Use a disposable fixture repository. Implement and test deterministic logic with a fake provider. Run lint, typecheck and tests, then report changed files, test commands/results, remaining risks and the next milestone. Stop at the milestone gate; do not implement later milestones automatically. Keep prompts and documentation concise; load only relevant files.
```

A minimal root `AGENTS.md` can contain: follow `docs/MVP.md` for current milestone; prefer deterministic logic; use fake providers in tests; no provider imports in core; no credentials; no pushes or destructive commands; keep scope narrow; run relevant tests and report blockers. Do not copy the full specification into every agent prompt.

## 18. References and decisions requiring verification

Official documentation consulted for design (verify locally against installed versions before implementation):

- [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference)
- [Claude Code hooks reference](https://code.claude.com/docs/en/hooks)
- [Claude Code settings](https://code.claude.com/docs/en/settings)
- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive)
- [Codex hooks](https://developers.openai.com/codex/hooks)
- [Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform)
- [Agent Skills specification](https://agentskills.io/specification)
- [AGENTS.md](https://agents.md/)
- [MCP architecture](https://modelcontextprotocol.io/docs/learn/architecture)
- [OpenAI plugin skills](https://developers.openai.com/plugins/build/skills)
- [Legacy claude-toolkit](https://github.com/vasibreban27/claude-toolkit) — design inspiration, especially bounded retries, Owns, checkpoints and tiered review.

This document is a design brief, not tested code. Provider capabilities, exact permissions, MCP isolation, event coverage and billing must be verified by M0/M2/M4 smoke tests. The name, technology stack, WSL2-first target, JSON storage, two-worker default and milestone boundaries are proposed design choices. Keep them revisable through ADRs, but avoid unbounded redesign before the first working release.
