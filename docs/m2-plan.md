# M2 handoff: provider adapters

Status: implemented 2026-12-04; deterministic verification is recorded in
`docs/verification.md`. No M2 live calls were made.
Source of scope: specification section 6 and the M2 roadmap exit gate.
Read this file plus the current contracts instead of loading the entire smoke history.

## Starting point and boundaries

The ordered plan below is retained as the implementation brief. The final adapter
profile is intentionally narrower than general provider configuration: unknown
settings profiles and linked Git roots block execution. See
`docs/provider-compatibility.md` and ADR 0003 for the implemented decisions.

M1 provides strict Zod contracts, the fake adapter, bounded shell-free process
execution, atomic state and the fake plan/approval round trip. M0 evidence is in
`docs/m0-results.json` and `docs/m0-followup.md`. The pinned WSL/Linux baseline is
Node 22.23.5, Claude Code 2.1.332 and Codex 0.172.0; Windows provider security is
not certified. Recheck installed versions before wiring flags.

Implement only CLI adapters, deterministic parsers, usage/error normalization and
fixtures. Keep real planning/build execution out of the application CLI until the
workflow milestone. No scheduler, worktrees, resume, role/skill context engine,
automatic installs, MCP integration or integration/push engine in M2.

## Contracts and files

Keep `ProviderAdapter`/`AgentRequest`/`AgentExecutionResult` in core provider-neutral.
Model IDs, native options, envelopes, environment names and hooks belong in adapters.
`output` remains untrusted `unknown`; caller-side Zod validation must follow a
successful adapter envelope before any state write or acceptance decision.
No additional runtime dependency is planned.

| Change when first required by a test | Purpose |
| --- | --- |
| `src/adapters/claude/` | Arguments, bounded JSON/stream parsing, version-specific policy |
| `src/adapters/codex/` | Arguments, JSONL completion events and native readiness |
| `src/infrastructure/process/runner.ts` | Small explicit environment/streaming extension if required |
| `tests/fixtures/providers/` | Synthetic or explicitly sanitized envelopes, never transcripts/auth |
| `tests/contracts/`, `tests/unit/`, `tests/integration/` | Adapter/caller contracts and fake-process verification |
| `docs/provider-compatibility.md` | Exact tested versions, platform, flags and limitations |

Inject the existing process runner as a function. Do not introduce a provider
registry framework, retry manager, generic plugin API or separate packages.
Keep the fake adapter available for all credential-free CI paths.

## Implementation order

1. Define synthetic fixtures and expected normalized results before process wiring.
   Cover valid output, malformed/partial JSON, nonzero exits, stderr warnings,
   auth/rate limits, timeout/abort, output caps, unknown events and missing usage.
2. Add parsers as small pure functions. For Codex, accept unknown event types but
   require a valid final result and completed-turn usage; do not double count
   cumulative/repeated events. For Claude, distinguish a result envelope from
   transport errors and validate its structured output locally with the expected
   Zod contract at the caller boundary.
3. Add fixed executable/argument builders and narrow per-invocation environment
   handling. The current runner intentionally omits HOME/auth configuration paths.
   Add only an explicit reviewed environment map if needed, with no inherited
   secret dump or provider-specific names in core. Do not copy the M0 `/usr/bin/env`
   workaround as a general execution API. Resolve executable paths before spawn,
   send prompts through stdin and keep `shell: false`.
4. Implement `probe` and `execute` using those pieces. Probes launch no model.
   Help flags advertise syntax, not proven enforcement; unsupported versions or
   missing required isolation must block the relevant operation. Honor AbortSignal
   and propagate unverified cleanup as a blocker. No provider switching/retries
   on auth, rate-limit or permission failures.
5. Test each real adapter with injected fake process results, then test both through
   the same existing local plan/task/report validators. Only separately approved
   live calls may extend the compatibility evidence. M0 approval is not a standing
   allowance for M2 calls.

## Decisions carried forward from M0

- Structured output and explicit hook denial are available on the pinned baseline;
  verify the restricted JSON Schema subset with actual plan/task/review schemas.
  The tiny M0 schema alone does not establish full schema compatibility.
- Claude `--max-turns` is accepted despite being absent from installed help. Use
  explicit JSON output, restricted tools/settings, empty MCP configuration and a
  bounded invocation; preserve existing user configuration and managed restrictions.
- Claude Bash sandboxing does not itself isolate native file/web tools. Read-only
  mode needs enforceable file-tool permissions as well as shell restrictions.
- Codex `exec --json --output-schema` and its standalone sandbox use distinct
  policy interfaces. Keep `--no-daemon` for fresh diagnostic execution when needed.
  Native hook readiness must check effective enabled/trusted state and the reviewed
  definition, not merely the existence of `hooks.json`. Never auto-trust a changed
  hook or use a trust/sandbox bypass flag.
- Hooks can fail open. They supplement the native sandbox and later independent
  scope/integration checks; passing hook fixtures do not authorize production writes.
- Unknown usage stays null. Claude cache-creation/read/input counters and Codex
  completed-turn/cache/reasoning fields have different semantics. Document coverage;
  never add overlapping counts or infer subscription allowance/API cost.
- Do not log prompts or raw tool transcripts. The M0 reports are sanitized evidence,
  not a production event-parser fixture corpus; create minimal targeted fixtures.

## M2 exit gate

Both adapters return locally validated envelopes and outputs through the caller
boundary, with consistent statuses and explicit unknown usage. Tests prove argument
construction, process/cancellation failure mapping and defensive parsing. Core has
no imports from real adapters. `npm run check` passes on Windows for deterministic
code and on the supported WSL/Linux runtime; generated schema drift checks pass
if contracts change. Document compatibility gaps rather than treating mocks as
proof of native security. Stop at this gate before M3 workflow work.

References checked 2026-12-04:
[Claude CLI](https://code.claude.com/docs/en/cli-reference),
[Claude sandbox](https://code.claude.com/docs/en/sandboxing),
[Claude hooks](https://code.claude.com/docs/en/hooks),
[Codex non-interactive mode](https://developers.openai.com/codex/noninteractive),
[Codex hooks](https://developers.openai.com/codex/hooks).
