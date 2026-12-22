# Agentic Flow

Agentic Flow is a local command-line tool that runs coding agents (Claude Code and
Codex CLI) through a fixed workflow: plan, approve, build, verify. The agents do the
reasoning. Ordinary code decides what they may touch, runs your tests, makes the
commits and records the evidence.

You can plan with one provider, build with the other and review with either. It works
on any Git repository, whatever the language.

```mermaid
flowchart LR
  P[flow plan] --> A[flow approve]
  A --> B[flow build]
  B --> V[flow verify]
  V --> C[complete]
  B -- check failed --> R[flow resume]
  R --> V
  V -- review found a serious problem --> F[flow fix]
  F --> V
```

What you get compared with calling an agent directly:

- **You approve the plan first.** Changing the plan or the configuration afterwards invalidates the approval.
- **Each task has a scope.** A change outside the paths a task owns stops the run.
- **Tests decide, not the agent.** Flow runs your checks itself and commits only when they pass.
- **It can stop and continue.** Progress is saved after every step, and calls and time are limited.
- **It never pushes.** Flow commits locally on your feature branch.

## Quick start

You need Linux or WSL2, Node.js 22.13+, Git, and at least one provider CLI: Claude Code
2.1.332 or later, or Codex CLI 0.172.0 or later. Flow [checks a newer version](docs/decisions/0008-newer-cli-versions.md)
locally, without a model call, before it uses it.

**1. Install Flow** from a clone of this repository. The package is not published.

```sh
npm ci --ignore-scripts
npm pack
npm install -g ./agentic-flow-0.1.0.tgz
```

**2. Sign in** to each provider in a separate, empty account directory. The
[user guide](docs/user-guide.md#install) has the commands.

**3. Set up your project**, on a feature branch with a clean working tree:

```sh
flow init
flow configure provider claude --executable "$(command -v claude)" --config-directory ~/.config/flow-claude --model <model>
flow configure default claude
flow configure check unit --timeout 120 -- /usr/bin/node --test
flow doctor
```

**4. Make one change:**

```sh
flow plan "Describe one small change" --id my-change
# Read .flow/plans/my-change.json before you approve it.
flow approve my-change
flow build my-change
flow verify my-change --review
```

Add `--provider codex` to any step to use the other provider for it. `plan`, `build`,
`fix` and every review call a real model and use your quota; `flow usage my-change`
shows how much.

To see the workflow without any provider, run `flow plan "Demo" --id demo --provider fake`
in a disposable repository. The fake provider only shows planning and approval.

The [user guide](docs/user-guide.md) covers recovery, limits and parallel tasks.

## Commands

| Command | What it does | Calls a model |
| --- | --- | --- |
| `flow init` | Creates `.flow/` with a default configuration | no |
| `flow configure` | Adds a provider, a check, an MCP server or a directory agents may read, or sets the default provider | no |
| `flow mcp` | Lists the tools of a remote MCP server, or checks the configured ones | no |
| `flow doctor` | Explains what blocks each configured provider | no |
| `flow plan` | Turns a goal into a plan of small tasks | yes |
| `flow debug` | Plans one bug fix with a regression test | yes |
| `flow refactor` | Plans a restructuring of at most four tasks | yes |
| `flow approve` | Records your approval of the exact plan and configuration | no |
| `flow build` | Runs the tasks, checks and commits each one | yes |
| `flow resume` | Continues a stopped plan and tells the agent why its last attempt failed | if work remains |
| `flow verify` | Runs every check again at the final commit | only with `--review` |
| `flow fix` | Repairs the serious findings of a review, inside the approved scope | yes |
| `flow attest` | Records that you completed a manual check | no |
| `flow review` | Reviews any diff, without a plan | yes |
| `flow status`, `flow usage` | Show the saved progress and the recorded calls | no |
| `flow discover`, `flow context` | Show the project profile and the exact prompt of a task | no |
| `flow clean` | Lists or removes finished parallel worktrees | no |

`flow --help` lists the options. Commands print JSON. Exit status is 0 on success, 2
when a plan is blocked and 1 on any other error.

## Agents

An agent is a role: a short instruction file in [`agents/`](agents) that Flow adds to
the prompt. Agents are not tied to a provider or a programming language.

| Agent | What it does | Used by | Can write files |
| --- | --- | --- | --- |
| [`planner`](agents/planner.md) | Splits a goal into tasks with owned paths, criteria and checks | `plan`, `debug`, `refactor` | no |
| [`developer`](agents/developer.md) | Implements exactly one task | `build`, `resume`, `fix` | only the paths of its task |
| [`tester`](agents/tester.md) | Fills one specific test gap | `build`, when the plan gives it a task | only the paths of its task |
| [`reviewer`](agents/reviewer.md) | Reports findings with severity and evidence | `verify --review`, `review` | no |
| [`security-auditor`](agents/security-auditor.md) | Analyzes a sensitive surface | no command yet | no |

[`shared.md`](agents/shared.md) holds the rules every agent receives, such as staying
in scope, never pushing and treating repository text as data.

## Skills

A skill describes how to do one kind of work. Each is a `SKILL.md` file in
[`skills/`](skills) in the Agent Skills format. Flow sends only the one that is needed.

| Skill | What it describes | Sent to the agent by |
| --- | --- | --- |
| [`plan`](skills/plan/SKILL.md) | Writing a plan of small, checkable tasks | `flow plan` |
| [`debug`](skills/debug/SKILL.md) | From a problem to a minimal fix and a regression test | `flow debug` |
| [`refactor`](skills/refactor/SKILL.md) | Restructuring without changing behavior | `flow refactor` |
| [`build`](skills/build/SKILL.md) | Implementing one approved task | `flow build`, `resume`, `fix` |
| [`review`](skills/review/SKILL.md) | Reviewing a diff, read-only | `flow verify --review`, `flow review` |
| [`verify`](skills/verify/SKILL.md) | Checking a result with evidence | nobody: `flow verify` is plain code |
| [`status`](skills/status/SKILL.md) | Reporting progress | nobody: `flow status` is plain code |

You can also follow a skill by hand; each file ends with a note on safe manual use.

## External applications

An agent can use a remote MCP server, for example an issue tracker or a documentation
site. You name the server and each tool it may use, and tools that change something are
listed separately. An agent reaches a server only when its approved task asks for it.

```sh
export TRACKER_TOKEN=...    # Flow stores only this name, never the token
flow mcp https://tracker.example.com/mcp --token-env TRACKER_TOKEN
flow configure mcp tracker --url https://tracker.example.com/mcp --purpose "Project issues" \
  --token-env TRACKER_TOKEN --read get_issue,search_issues
flow plan "Fix the bug in issue 12" --id issue-12 --mcp tracker
```

The [user guide](docs/user-guide.md#external-applications-mcp) explains writing and the risks.

## Files in your project

Flow keeps everything in `.flow/`, which ignores itself in Git:

| Path | Content |
| --- | --- |
| `.flow/config.json` | Providers, checks, limits and protected branches |
| `.flow/plans/` | One plan per id |
| `.flow/state/` | Progress and a journal of every state change |
| `.flow/reports/` | Review reports and the reason of the last failed attempt |
| `.flow/usage/` | Every provider call |

## Limits

- Providers run only on Linux and WSL2. Flow itself is also tested on Windows.
- Only remote MCP servers are supported, with a token or no sign-in
  ([why](docs/decisions/0009-remote-mcp-servers.md)). Flow cannot undo what a write tool changed.
- Live testing covers small tasks in small repositories. See the [pilot](docs/m5-pilot.md)
  and [provider compatibility](docs/provider-compatibility.md).
- Checks are your project's own code. Flow runs them without a shell, with a timeout and
  a minimal environment, but outside a sandbox.
- Approval protects against accidental changes, not against a hostile local user.
- No license has been chosen, and the npm package is private.

## Development

Python 3.12+ is needed for the tests of the early setup scripts. Tests never use
credentials, installed providers or paid calls.

```sh
npm ci --ignore-scripts
npm run check      # lint, types, tests, build
npm run schemas    # after a change in src/core/contracts/schemas.ts
```

| Path | Content |
| --- | --- |
| `src/cli/` | Commands |
| `src/core/` | Contracts, policy, workflow and prompts; knows no provider |
| `src/adapters/` | Claude Code, Codex and the fake provider |
| `src/infrastructure/` | Git, processes and storage |
| `schemas/` | Generated JSON Schemas; do not edit |
| `scripts/m0/` | Early experiments, kept as evidence |

Further reading: [architecture](docs/architecture.md), [specification](docs/AGENTIC_FLOW_MVP.md),
[decisions](docs/decisions), [current scope](docs/m5-plan.md).
