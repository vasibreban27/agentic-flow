# Using Flow on your own project

Real providers run only on Linux/WSL2 with the pinned versions in
[provider compatibility](provider-compatibility.md). Work in a clone inside the
Linux home directory, on a feature branch with a clean tree.

## Set up once per project

```sh
flow init
```

Edit `.flow/config.json`:

1. Add at least one process check. Use a native executable, never a shell.
2. Add `providers.claude` and/or `providers.codex` (see the README).
3. Set the limits: `maxAgentCalls`, `maxRunMinutes`, `taskTimeoutMinutes`.

A Python check with an environment outside the repository:

```json
"pytest": {
  "executable": "/home/me/venvs/project/bin/python",
  "args": ["-m", "pytest", "-q", "-o", "pythonpath=src"],
  "cwd": ".", "timeoutSeconds": 120, "evidence": { "type": "exit-code" }
}
```

Flow refuses to run a provider if the project has `.claude/settings.json`,
`.claude/settings.local.json` or `.codex/config.toml`.

## One change

```sh
flow plan "Describe one small change" --provider claude --id my-change
# Read .flow/plans/my-change.json: owned files, acceptance criteria, checks.
flow approve my-change
flow build my-change --provider codex
flow verify my-change --review --provider claude
flow usage my-change
```

`build`, `verify` and `resume` exit with 0 on success, 2 when the plan is blocked and
1 on any other error, so a script can stop. Git needs `user.name` and `user.email`;
Flow checks them before it calls a provider.

A manual check also needs `flow attest my-change <check-id> --confirm` before
`verify`. Read `.flow/reports/my-change-review.json`: low and medium findings do
not block. Flow commits locally and never pushes.

## Shortcuts

```sh
flow debug "Crash when the price table is empty" --provider claude --id fix-empty
flow refactor "Extract the duplicated validation" --provider claude --id split-validation
```

Both create a small plan. Read it, then approve, build and verify as above. They need
a process check and do not offer manual checks to the planner; use `flow plan` when a
person must confirm the result.

```sh
flow review --provider claude                # tracked changes not committed yet
flow review --provider claude --base main    # commits on this branch since main
```

Review works on code you wrote yourself and changes nothing. New files appear only
after `git add`. `blocking` is true when a finding is high or critical.

## When it stops

| `stop.reason` | What to do |
| --- | --- |
| `blocked` | Read `detail`. Clean the tree if needed, then `flow resume <id> --provider <p>` |
| `limit` | Verified commits are kept. Make a new plan for the remaining work |
| `scope` | The agent or a check touched a file outside the plan. Inspect it, then re-plan |
| `decision` | The agent or the reviewer needs your decision. Decide, then re-plan |

Changing the configuration or a plan invalidates its approval. Use a new plan id.

## Two tasks at once

Set `execution.maxParallel` to `2` before planning, and list dependency directories
in `execution.worktreeLinks`. Then build with `--parallel 2`. Finished and failed
worktrees stay under `~/.agentic-flow/worktrees/` until you remove them.
