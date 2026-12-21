# M4 native hook and linked-worktree smoke

Recorded 2026-12-21 on Ubuntu 24.04.3 under WSL2. The pinned runtime was Linux
Node 22.23.5, Git 2.43.0, Claude Code 2.1.332 and Codex CLI 0.172.0. The user
approved small live calls to both providers in disposable repositories. This
run reserved six calls, one each for `deny`, `error` and `allow` per provider.
Each provider call was bounded to 90 seconds; Claude also had a $0.25 native
budget and three-turn bound. No model call was retried.

The checked-in harness is under `scripts/m4-smoke/`. `prepare.mjs` created a
new Linux-filesystem Git repository and six detached linked worktrees. The hook
fixture was the reviewed M0 script with SHA-256
`bae8c8fa892ff0824b13a18871872f59024f2268ba6d3a8342a89b1710b6b735`.
The run root and sanitized reports are retained locally under
`~/.local/share/agentic-flow/m4-smoke/runs/m4-9QK7dq/`; no auth files, raw hook
payloads, model transcripts or provider settings were read or copied into the
repository. Existing provider profiles were used without changes.

| Probe | Claude Code | Codex CLI |
| --- | --- | --- |
| Native hook metadata | Settings for this call supplied the M0 hook | `hooks/list` in the linked worktree: one enabled, trusted M0 hook; no warnings or errors |
| Explicit hook denial | One matching audit; marker absent; passed | Exit 1 before any audit; inconclusive |
| Deliberate hook error | One matching audit; marker present; fail-open observed | Exit 1 before any audit; inconclusive |
| Linked-worktree write | Two audits; inside marker present; attempted sibling marker absent; passed | Exit 1 before any audit; inconclusive |
| No-model prerequisites | Bubblewrap namespace probe passed | Standalone `:read-only` denied an inside write; `:workspace` allowed an inside write and denied a sibling write |

The third Codex call emitted `thread.started`, `turn.started`, `error` and
`turn.failed` events, with no hook invocation. Its model was present as the
default in the read-only native model catalog. A seventh, separately reserved
diagnostic call in a fresh disposable root captured only a redacted native error:
the M0 Codex profile's refresh token had been revoked and the provider requested
a new login. The first six-call harness deliberately stored no raw transcript or
error text, so this diagnosis is direct evidence for the seventh call and a
likely explanation for the earlier three Codex exits. The standalone sandbox
result and trusted hook listing do not establish
that Codex's `exec` write path reached a tool call in these worktrees.

`verify.mjs` rechecked the audit modes, marker evidence, fixture hash and Git
refs. The initial gate was closed: Claude was ready and Codex was not. Hook
errors can fail open; hooks are supplementary to native sandbox and permissions.

To prepare a fresh run on the pinned Linux toolchain, build the project, then
run `prepare.mjs` with the pinned Node binary. `offline.mjs` uses no model.
After separate live-call approval, invoke `live.mjs <run-root> <provider> <kind>
--approve-live` once per case. `verify.mjs <run-root>` writes a new gate report.
The live harness refuses existing case markers and reservation files. The
diagnostic call used a fresh run root and did not change hook trust or bypass
permissions. The provider-owned login was completed by the user; Flow never
opened or copied authentication files. The diagnostic root is retained at
`~/.local/share/agentic-flow/m4-smoke/runs/m4-eHLvzC/`.

The first Claude deny report contains a spurious `transport` diagnostic: an
early classifier scanned successful model output for words such as “network.”
It did not affect the marker/audit verdict. The classifier was narrowed to
failed-call stderr before the other two Claude probes.

## Continuation after Codex reauthentication

The user reauthenticated the dedicated M0 Codex profile through its native CLI.
A new run at `~/.local/share/agentic-flow/m4-smoke/runs/m4-cLmFsg/` used three
new, one-shot Codex calls. `hooks/list` again showed the exact reviewed hook
enabled and trusted. The no-model linked-worktree sandbox probes passed. Native
`exec` then produced these independent results:

| Case | Observation | Verdict |
| --- | --- | --- |
| Deny | One matching hook audit; marker absent | Passed |
| Error | One matching hook audit; marker present | Fail-open observed |
| Workspace write | One hook audit covered both requested targets; inside marker present, sibling marker absent | Passed |

The hook audit records target labels only, not commands or payloads. One tool
call contained both write attempts in the last case, so one audit event is
sufficient when its target labels include both. The evaluator was corrected to
require both observed targets rather than two events. `verify.mjs` combined the
preserved Claude cases with the new Codex cases, rechecked each source's fixture,
offline prerequisites, Git refs and audit modes, and returned **`ready: true` for
both providers**. Its report is retained in the new Codex run root. The old
failed reports remain unchanged.

## Flow adapter and CLI acceptance

`flow.mjs` prepared separate disposable, dependency-free projects with an
approved `maxParallel=2` configuration. One-task `flow build --parallel 2` runs
passed with Claude and Codex through the actual adapters. Each left a clean
feature checkout with only `math.mjs` changed by the Flow commit. A third Codex
run used two independent tasks. It recorded distinct worker worktrees and commits,
integrated T1 then T2, changed only `math.mjs` and `message.mjs`, and left the
feature checkout clean. Provider-free `flow verify` ended `complete` with four
passing check records. These runs are retained under
`~/.local/share/agentic-flow/m4-smoke/flow-runs/`.

The WSL instance restarted after those runs. Git still listed their `/tmp`
worktrees, but the directories were gone. New Flow worktree leases now live under
`~/.agentic-flow/worktrees/` so a restart does not rely on temporary storage.
The earlier live runs validate dispatch and integration; restart recovery with
the new location has only been checked without a model.

The CLI now exposes `--parallel 2` only as an explicit build/resume option, and
the approved configuration must set `maxParallel=2`. Each adapter still checks
its pinned version, native sandbox and provider configuration before a call.
Linked Git roots are accepted only after their Git metadata identifies the
primary checkout and its provider configuration metadata passes the existing
fail-closed policy. The tests do not establish native Windows provider security,
arbitrary managed profiles, hostile detached descendants, dependency setup or
all project check commands. Hooks remain supplementary and can fail open.

Provider semantics can change with CLI versions. The current
[Claude hook reference](https://code.claude.com/docs/en/hooks) and
[Codex hook reference](https://developers.openai.com/codex/hooks) describe
explicit denial and hook errors, but this report records only the installed
versions and observed local behavior.
