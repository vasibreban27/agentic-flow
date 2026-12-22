# M5 pilot on a real Python project

Recorded 2026-12-21 on Ubuntu 24.04 under WSL2 with the pinned toolchain (Node
22.23.5, Claude Code 2.1.332, Codex CLI 0.172.0). The user approved at most 12 live
calls and the installation of pandas, numpy and pytest in a separate environment.
Nine calls were made. The project was a clone on branch `flow/pilot`, with no
remote. The assistant that ran the pilot also approved the plans, at the user's
request.

| Plan | Calls | Result |
| --- | --- | --- |
| `tests1`, sequential: Claude plan, Codex build, Claude review | 4 | First build blocked; `resume` completed it. Review: no findings |
| `par1` | 1 | Plan rejected: the model wrote `tests/` with a trailing slash |
| `par2`, `--parallel 2`: Claude plan, two Codex workers, Claude review | 4 | `complete`; workers overlapped in time; integrated in plan order. Review: one low finding |

`flow usage` reported complete token coverage for `tests1` and `par2`. Codex did
not report a cost, so that total stays `null`.

## Problems found and fixed

1. The worker prompt named a check but not its command, so Codex reported a
   blocker when `pytest` was not on its path, although its files were correct. The
   prompt now contains the approved check definition and says that Flow runs it.
2. One trailing slash in a planned path discarded the whole plan. That spelling is
   now normalized before the unchanged path policy runs.

## Shortcuts and review trial

Also on 2026-12-21, with nine more approved calls on clones of the same project:

| Command | Calls | Result |
| --- | --- | --- |
| `flow debug`: Claude plan, Codex build | 2 | `built`. The regression test failed on the old source and passed on the new one. Not verified: the plan added `human-review`, which waits for a person |
| `flow refactor`: Claude plan, Codex build, Claude review | 4 | First build blocked at the commit; `resume` completed it. Review: no findings |
| `flow review` on two seeded defects, once per provider | 2 | Claude and Codex both reported exactly those two; a changed `.env` was excluded |
| `flow review --base` on the pilot branch | 1 | No findings, although the duplicate-label defect was in the diff |

It exposed three problems, fixed afterwards and covered by tests, not by new live
calls: a missing Git identity was found only after the paid call; a blocked `build`
exited with 0; and shortcut plans could add a manual check nobody asked for.

## Retry, review fix and read limits

On 2026-12-22, with seven approved calls on small disposable JavaScript projects:

| Trial | Calls | Result |
| --- | --- | --- |
| `build`, failed check, `resume` (Claude), review (Codex) | 3 | `complete`. The failed check demanded a rule that was in no file the agent could open; the second attempt followed it |
| Review (Claude), `fix` (Codex), new review (Claude) | 3 | `complete`. The review reported a planted path traversal as high; after the fix there were no findings |
| First version of the retry trial (Claude) | 1 | Passed at once, because the agent had read the check script outside the project |

The plans were written by hand and the planted defect came from a script, so planning was
not tried. Two problems were fixed afterwards:

1. Agents could read files outside the project
   ([ADR 0007](decisions/0007-confined-agent-reads.md)). The limits were checked on WSL2
   with both pinned CLIs driven by a local stand-in for the model API: home, `/mnt`, the
   account directory and the primary checkout were hidden from a worktree, while Git, linked
   dependencies and a configured virtual environment worked. No live model call used them yet.
2. The reviewer reported the rule from the failed check as unrequested. It now receives
   the corrected failure. Tests cover this, not a live call.

## Limits of this evidence

- Small tasks in one small Python repository; Codex was the only builder.
- `execution.worktreeLinks` was not needed here, because the Python environment is
  outside the repository. It was checked with a scripted
  adapter only, on Windows (junctions) and on WSL2 (symlinks).
- The call and time limits were not reached live; tests cover them.
- Native Windows provider execution remains unverified.
