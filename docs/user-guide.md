# Using Flow on your own project

Real providers run only on Linux/WSL2, from the versions in
[provider compatibility](provider-compatibility.md) on. Work in a clone inside the
Linux home directory, on a feature branch with a clean tree.

## Install

In a clone of this repository, with Node 22.13 or later:

```sh
npm ci --ignore-scripts
npm pack
npm install -g ./agentic-flow-0.1.0.tgz
flow --help
```

The package is not published. `npm install` downloads only its one dependency, `zod`.

Each provider needs its own empty account directory, separate from your normal one.
Sign in there with the provider's own CLI; Flow never opens those files:

```sh
mkdir -p -m 700 ~/.config/flow-claude ~/.config/flow-codex
CLAUDE_CONFIG_DIR=~/.config/flow-claude claude     # sign in, then exit
CODEX_HOME=~/.config/flow-codex codex login
```

### Updating a provider CLI

Update Claude Code or Codex as usual, then run `flow doctor` in a configured project. The
first time it sees a newer version, Flow tests that version's sandbox on your computer for
some seconds, without a model call. If a limit does not hold, `doctor` names it and Flow
refuses that version; go back to the previous one. Versions older than the tested ones are
always refused. If you installed Codex with npm, `node` must be in the same directory as
`codex` or in `/usr/bin`.

## Set up once per project

```sh
flow init
flow configure provider claude --executable "$(command -v claude)" --config-directory ~/.config/flow-claude --model <model>
flow configure provider codex --executable "$(command -v codex)" --config-directory ~/.config/flow-codex --model <model>
flow configure default claude    # used when --provider is omitted
flow configure check pytest --timeout 120 -- /home/me/venvs/project/bin/python -m pytest -q -o pythonpath=src
flow configure readable /home/me/venvs/project    # lets agents run that tool too
flow doctor
```

A check needs a native executable, never a shell. `configure` only adds entries; edit
`.flow/config.json` to change one, to use different models per tier, or to set the
limits `maxAgentCalls`, `maxRunMinutes` and `taskTimeoutMinutes`. `doctor` lists what
blocks each configured provider. `ready` does not prove that you are signed in.

Agents can read the project, system files and the directories added with
`configure readable`, nothing else in your home directory or under `/mnt`. Without that
line Flow still runs the check, but the agent cannot try it first; `doctor` tells you.
Never add a directory that holds keys or passwords. Checks themselves are not sandboxed.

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

`build`, `verify`, `fix` and `resume` exit with 0 on success, 2 when the plan is blocked and
1 on any other error, so a script can stop. Git needs `user.name` and `user.email`;
Flow checks them before it calls a provider.

A manual check also needs `flow attest my-change <check-id> --confirm` before
`verify`. Read `.flow/reports/my-change-review.json`: low and medium findings do
not block. Flow commits locally and never pushes.

An explicit `--provider` always wins over the default one.

## When a check fails

`build` stops and names a report with the reason and the end of the check's output:

```sh
flow resume my-change
```

The agent receives that reason, and so does a later review. If you did not touch its changes, it continues from
them. If you discard them first, it starts again but still knows what went wrong. If
you edited them, Flow refuses: commit or discard your edits. Each task has at most two
attempts (`maxAttemptsPerTask`). Tasks built with `--parallel 2` have only one.

## When the review finds a serious problem

A `high` or `critical` finding stops the plan with `decision`. Read the report, then:

```sh
flow fix my-change              # one developer call, only in paths the plan owns
flow verify my-change --review  # reviews the whole change again
```

A manual check must be attested again, because the fix is a new commit. There is one
fix round per plan (`maxReviewFixRounds`, 0 turns it off). If the finding is wrong or
needs files outside the plan, do not run `fix`; make a new plan or decide yourself.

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

## External applications (MCP)

Agents can use remote MCP servers. Flow never starts a local server, because it would run
outside the sandbox with all your rights.

**1. Look at the server's tools.** This calls none of them:

```sh
export TRACKER_TOKEN=...    # in your shell only, not in the project
flow mcp https://tracker.example.com/mcp --token-env TRACKER_TOKEN
```

Create the token in that application, with the fewest rights that are enough. Servers that
offer only a browser sign-in do not work. `readOnly: null` means that the server does not
say whether a tool changes data; read its description.

**2. Allow the tools you need**, by exact name:

```sh
flow configure mcp tracker --url https://tracker.example.com/mcp --purpose "Project issues" \
  --token-env TRACKER_TOKEN --read get_issue,search_issues --write add_comment
flow mcp    # checks every enabled server
```

**3. Plan with it.** `--mcp` lets the planner read from the server. The planner also decides
which tasks need it later:

```sh
flow plan "Fix the bug in issue 12 and comment on the issue" --id issue-12 --mcp tracker
```

Look at `mcp` in each task of the plan and at `externalWrites` in the output before you
approve. A task with `write` access uses its write tools without asking again, and **Flow
cannot undo what they change**. A second attempt can repeat it, so check the application
before `flow resume`.

The token must be set in every shell where you run `plan`, `build` or `resume`; otherwise
Flow stops before the paid call. What a server returns goes to the model provider, and it
can contain text that tries to mislead the agent. Use servers you trust, and allow write
tools only when a task needs them. `debug` and `refactor` can read but never write.

## When it stops

| `stop.reason` | What to do |
| --- | --- |
| `blocked` | Read `detail`; for `UNSUPPORTED_CAPABILITY`, run `flow doctor`. Then `flow resume <id>`. After a failure other than a check, clean the tree first |
| `limit` | Verified commits are kept. Make a new plan for the remaining work |
| `scope` | The agent or a check touched a file outside the plan. Inspect it, then re-plan |
| `decision` | After a review: `flow fix <id>`. Otherwise decide, then re-plan |

Changing the configuration or a plan invalidates its approval. Use a new plan id.

## Two tasks at once

Set `execution.maxParallel` to `2` before planning, and list dependency directories
in `execution.worktreeLinks`. Then build with `--parallel 2`. Worktrees stay under
`~/.agentic-flow/worktrees/` until you remove them:

```sh
flow clean              # list this project's worktrees; removes nothing
flow clean --confirm    # remove the ones marked removable
```

A worktree is removable when all its commits are on its branch and nothing in it is
uncommitted. `ignored` names the Git-ignored files that are deleted with it, so copy
any result file you need first. Unfinished, stopped or changed worktrees are kept:
inspect one, then remove it yourself with `git worktree remove <path>`.

## Recovery after a crash

- `flow resume` continues from the saved state. If Flow crashed between a commit and
  saving it, `resume` recognizes that commit.
- "Flow mutation locked" means another Flow command is running or one crashed. Make sure
  none is active, then delete `.flow/state/mutation.lock`.
- A plan id cannot be reused, not even after a failed plan. Choose a new one.
- If HEAD moved outside Flow, `resume` refuses. Inspect the branch and make a new plan.
