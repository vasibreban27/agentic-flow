# ADR 0003: bounded provider adapters before workflow integration

Accepted 2026-12-04 for M2. No new dependencies or live calls.

Keep the existing provider-neutral contracts. Add two small CLI adapters, pure
parsers and one shared caller boundary (`executeValidated`). Models, native flags,
error envelopes, cache semantics and configuration paths stay under `adapters/`.
The CLI continues to select only fake; M3 will own real workflow integration.

Use the existing process runner as an injected function. Extend it with an explicit
environment map and a bounded stdout callback that can write protocol responses.
The latter is required for native Codex initialize/hooks/list, not a model loop.
Keep combined output at 1 MiB, total protocol stdin at 1 MiB, finite timeouts,
shell-free arguments and verified POSIX group termination. Reject loader injection
variables. Prompt text is stdin; no transcript or raw native errors are persisted.

Restrict initial runtime support to the M0 pinned Linux versions. Recheck native
version and isolation prerequisites for each execution. Help is not enforcement.
Claude readers get only file-reading tools; developers get sandboxed Bash alone.
Codex uses native read-only/workspace-write with approval escalation disabled.
No MCP request is supported. No native trust is created: enabled Codex hooks must
be effectively trusted and match all caller-reviewed definition hashes.

Do not add a configuration parser or silently drop user restrictions. Inspect only
metadata and block unsupported account/project settings profiles. Block linked Git
roots until main-checkout configuration is handled with the worktree milestone.
Existing native managed restrictions remain authoritative. Managed deployments and
full tool/MCP isolation require separate compatibility evidence before workflow use.

Bounded capture is sufficient at this stage: parse Claude's final JSON envelope and
Codex JSONL only after process completion. Ignore unknown event types, require a
completed turn/final structured message, reject malformed or ambiguous terminal
events, and take final usage once. Unknown counters remain null; Claude cache
creation is not merged into input, Codex cached/reasoning subsets are not added.

M2 tests establish defensive parsing and local schema validation, not native model
acceptance of every generated schema. Native hook errors remain fail-open as
observed in M0. Do not equate any adapter result or worker report with independently
verified changes or tests; those gates belong to subsequent milestones.
