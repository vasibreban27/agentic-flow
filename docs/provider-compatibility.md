# Provider compatibility

Minimum versions: Claude Code 2.1.332 and Codex CLI 0.172.0. Newer ones run after a local check
([ADR 0008](decisions/0008-newer-cli-versions.md)); see the last section. The sections in between
describe earlier checkpoints, when only the minimum versions and no MCP servers were accepted.

## M2 checkpoint

Recorded 2026-12-04. M2 uses no live model calls and adds no dependencies. The M0
16-call evidence is unchanged; it does not cover the new adapter invocation in full.

| Surface | Claude Code | Codex CLI |
| --- | --- | --- |
| Version selected and local help checked | 2.1.332 | 0.172.0 |
| Runtime | Linux/WSL2, Node 22.23.5 baseline | Linux/WSL2, same baseline |
| Transport | `-p --output-format json --json-schema` | `exec --json --output-schema` |
| Prompt | stdin | stdin (`-`) |
| Result | successful `result` + `structured_output` | last completed agent message + `turn.completed` |
| Unknown usage | null | null |
| Readers | restricted Read/Glob/Grep, no shell/write tools | native permission profile, workspace read-only |
| Developers | sandboxed Bash only, 8-turn limit | native permission profile, workspace writable, bounded invocation |
| Hooks | no installation/readiness claim (`nativeHooks: false`) | effective native trust plus reviewed hashes required for enabled hooks |
| MCP | disabled; nonempty requests blocked | disabled; nonempty requests blocked |
| Reads outside the workspace | `blockReadsOutsideWorkingDirectories` plus named directories | profile: system files, own package, named directories; account directory denied |

## Invocation and gates

These are library modules, not CLI options. Constructors require absolute native
executable, home and provider configuration-directory paths plus a model mapping
for all three tiers. The process-runner function is optionally injectable. Paths
are explicit trusted composition input, never inferred from an agent response.
Use a dedicated provider-owned account directory; sign in using the provider CLI,
never copy credentials. Execution requires that directory to exist and checks its
canonical relationship to the workspace. The adapters never open authentication files.

`probe()` launches no model and returns all-false capabilities on unsupported
runtime/readiness. It checks installation/isolation at the configured home, not
authentication entitlement or a future workspace. `execute()` rechecks its actual
canonical workspace and native prerequisites. A successful probe is not permission
to run a model; the caller must obtain approval separately.

Linux is the only supported native execution platform. Other versions/platforms,
nonempty MCP requests, unknown model tiers, writes by non-developers, overlapping
workspace/account paths, linked Git roots, and oversized input are blocked. Input
is at most 1 MiB; schema JSON at most 64 KiB; combined native output at most 1 MiB.
Each prerequisite is bounded by 10 seconds, and execution has a whole-operation
deadline as well as a model-process timeout. No retries or provider fallback occur.

Claude requires a working Bubblewrap namespace invocation and socat. Runtime
settings require sandbox availability, forbid unsandboxed fallback, restrict tools,
disable connectors and supply empty strict MCP configuration. File-reader tools
do not inherit Bash sandboxing; restricting the tool set and restricted mode are
separate measures. Local managed MCP files block this initial profile.

Codex requires a successful native sandbox launch and a bounded read-only
app-server initialize/hooks/list exchange, plus feature metadata. Enabled hooks
must be trusted by Codex and match the caller's `reviewedHookHashes`; every requested
hash must be present. Missing/changed/untrusted hooks or native diagnostics block.
This code never writes trust or uses bypass flags. The readiness server is terminated
as a process group once its response is received; unverified cleanup blocks execution.
The output schema is an exclusive private temporary file, removed even on failure.

The final no-model checks passed Claude prerequisites and the independent Codex
hook-metadata exchange on the pinned WSL baseline. Codex's existing M0 account
profile contains `config.toml`, so the adapter itself correctly reports unavailable
for that profile. Nothing was changed to make it pass.

Existing Claude account `settings.json`, project `.claude/settings.json` or
`settings.local.json`, and Codex account/project `config.toml` block execution.
Only metadata is inspected: configuration might contain secrets. Nothing is
deleted, parsed, migrated or overwritten, and Codex's `--ignore-user-config` is
not used. This intentionally supports an auth-only profile before explicit profile
compatibility is implemented. Native managed restrictions are not overridden;
enterprise/remote-managed configurations are not certified by these tests.

## Parsing and local acceptance

Call `executeValidated(adapter, request, expectedZodSchema, signal)` before accepting
output. It validates the neutral envelope and expected plan/task/review payload,
rejects contradictory success and ignored cancellation, and strips output from
failures. A plan must additionally pass `validatePlan` for graph/path/check policy
before persistence. Task identity, changed files, commits and deterministic test
evidence still require the future workflow/integration engine.

Malformed/truncated JSON, missing terminal output, conflicting multiple turns and
errors with exit zero fail. Codex unknown event types are ignored; exact duplicate
terminal events do not double count usage. Missing or invalid usage fields stay
null. Stdout/stderr are bounded in memory, never logged by adapters; stderr warnings
alone do not invalidate otherwise successful output. Cancellation preserves a
cancelled status unless cleanup is unverified, which takes precedence as blocked.
Timeout, missing executable, unsupported capabilities, native auth/rate/permission
failures and invalid output have explicit neutral codes. Unknown native failures
map to `PROCESS_FAILED` without returning raw error text.

| Usage field | Claude source/meaning | Codex source/meaning |
| --- | --- | --- |
| inputTokens | literal `usage.input_tokens`, excludes additional cache counters | completed-turn `input_tokens`, includes cached subset |
| outputTokens | `usage.output_tokens` | completed-turn `output_tokens` |
| cachedInputTokens | `cache_read_input_tokens` | `cached_input_tokens`, subset of input |
| reasoningTokens | null | `reasoning_output_tokens` when supplied, subset of output |
| estimatedCostUsd | provider-reported `total_cost_usd`, never inferred | null |

Claude cache-creation counters are deliberately unrepresented. These normalized
fields are not comparable total prompt counts; do not sum overlapping subsets or
infer subscription allowance. Native pricing/entitlement remains provider-owned.

## Evidence limits

Synthetic fixtures and injected runners validate both adapters against real local
Zod plan/task/review contracts. A disposable Node shim verifies stdin and the real
process boundary without a provider account. Tests exercise flags, budgets, parsing,
native metadata rejection, cancellation and cleanup. M0 independently established
the tiny structured schema, selected boundaries and explicit hook denial on its
pinned flags; error/malformed hooks failed open for both providers.

Full native acceptance of plan/task/review schemas and these stricter M2 profiles
has not been live-tested. Managed MCP, all native tools, Windows provider isolation,
hostile detached descendants and production worktree integration remain unverified.
Do not register real adapters in the Flow CLI until the subsequent workflow/safety
gates and separately approved compatibility checks are met.

Official references and local help checked 2026-12-04:
[Claude CLI](https://code.claude.com/docs/en/cli-reference),
[Claude settings](https://code.claude.com/docs/en/settings),
[Claude MCP](https://code.claude.com/docs/en/mcp),
[Codex non-interactive](https://developers.openai.com/codex/noninteractive).

## Configuration and construction (M3 slice 6)

Providers are now configured in `.flow/config.json` (`providers.claude`,
`providers.codex`) and constructed only by the CLI composition root
(`src/cli/providers.ts`), never by core or by workflow code. Nothing else about
compatibility changes: the invocation gates, parsing and evidence limits above
stand as written. No live verification was done in this slice and no real provider
CLI was started; real planning, build and review stay untested live until slice 8.

## M3 slice 8 live smoke — 2026-12-20

The statements above describe the M2 and M3 slice 6 checkpoints. This section
records the subsequent, explicitly approved M3 live calls. Host: Ubuntu 24.04.3
LTS on WSL2; Linux Node 22.23.5, Git 2.43.0, Claude Code 2.1.332 and Codex CLI
0.172.0. All runs used new repositories in the Linux home filesystem, an auth-only
Codex profile signed in by the user, the existing dedicated Claude profile, empty
MCP configuration, no dependency installation and no changes to existing provider settings.
Claude used the `sonnet` alias; the resolved model ID was not recorded. Codex used
`gpt-6.2-sol`, chosen from that login's read-only native `model/list` response.

| Disposable run | Observed result | Independent evidence |
| --- | --- | --- |
| Claude plan → Codex build → Claude review | `complete` | `node-test` exit 0 during build and at final HEAD; only `math.mjs` in Flow commit `bd7e31ba`; zero review findings; clean tree |
| Codex plan → Claude build → Codex review | `complete` | Same two `node-test` passes; only `math.mjs` in Flow commit `48d24d72`; zero review findings; clean tree |
| Claude plan → Codex build, interrupted after `task-verified` → provider-free `resume` → Claude review | `complete` | Checkpoint stayed `running` with task `verified`; resume finished `built` without another worker call, still one attempt and commit `c6bf3d74`; final check and review passed |

The first Claude planning attempt failed before a model call: the CLI had sent
Zod's default JSON Schema draft 2020-12, which the pinned native CLI rejected.
Plan, task-report and review-report output schemas now use draft-07, matching the
generated `schemas/` artifacts; all three real output shapes were accepted in the
successful runs. The first Codex build reached the provider but failed because
`gpt-5.3-codex` was not supported for this ChatGPT login. Its blocked plan was
preserved. A new disposable run using a model advertised by the native catalog
passed; no authentication files were copied or examined.

Usage was returned for planning and review but is not yet persisted for developer
build calls. In the first successful direction, Claude reported 4 input, 709
output and 12,742 cached-input tokens for planning (provider cost $0.0193922),
and 2 input, 113 output tokens for review (cost $0.027798). In the reverse
direction, Codex reported 16,412 input and 293 output tokens for planning and
15,884 input and 41 output tokens for review; cost remained unknown. These
provider counters have different meanings, as described above. They are not a
run total or a billing reconciliation.

These observations establish the M3 sequential workflow on one tiny task and the
pinned WSL2 host only. They do not establish native Windows provider execution,
production sandbox security, managed-profile compatibility, arbitrary project
instructions, dependency setup, hostile descendants, M4 worktrees or parallel
integration. No native hooks were enabled (`nativeHooks: false`). The mock suite
remains the broader state/scope regression evidence; this smoke provides narrow
live provider compatibility evidence.

## M4 slice 6 linked-worktree smoke — 2026-12-21

The same pinned WSL2 toolchain was used for six newly approved, bounded model
calls in disposable linked worktrees. Claude's explicit hook denial blocked the
marker, its deliberate hook error allowed the marker (fail-open), and its sandbox
allowed an inside write while denying an attempted sibling write. Codex's native
`hooks/list` reported the reviewed M0 hook enabled and trusted in the linked
worktree, and standalone sandbox probes passed read-only, workspace and sibling
write cases without a model. Its three model calls exited with code 1 before a
hook audit or marker. A seventh diagnostic call in a fresh fixture reported a
revoked refresh token in the dedicated M0 profile. Native linked-root write
behavior remains inconclusive pending provider-owned reauthentication and a new
fixture run.

That first M4 write gate was closed. After provider-owned reauthentication,
Codex passed denial, observed fail-open hook error, and inside/sibling writes
in a fresh linked worktree. The combined gate passed using the preserved Claude
evidence. The adapters now inspect linked-root and primary-checkout provider
configuration metadata, and the CLI supports explicit `--parallel 2` builds
when the approved config sets `maxParallel=2`. A live one-task Flow build passed
with each provider; a two-task Codex wave used distinct worktrees, integrated
in plan order and completed final verification. Full sanitized evidence and
procedure are in `docs/m4-native-smoke.md`. No credentials or provider settings
were read or modified, no dependency was installed, and native Windows behavior
is unverified.

## Newer versions and remote MCP: 2026-12-22

The compatibility check ran in WSL2 with the real CLIs, a local stand-in for the model API
and a local MCP server. No model was called.

| CLI | Developer and reader limits | MCP: allowed tool runs, other tool does not, token hidden |
| --- | --- | --- |
| Claude Code 2.1.332 | passed | passed |
| Claude Code 2.1.356 | passed | passed |
| Codex CLI 0.172.0 | passed | passed |
| Codex CLI 0.179.0 | passed | passed |

As a control, five limits were weakened one at a time in temporary copies: Codex network,
reader access and tool list, and the Claude sandbox and tool list. The check refused each one
with the matching reason.

Not verified: a live model call with the newer versions, a real remote MCP server, and MCP
servers with very many tools.
