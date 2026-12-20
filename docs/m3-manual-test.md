# Try the M3 workflow manually on this WSL2 host

This walkthrough creates a disposable repository under the Linux home directory.
It uses the already installed, pinned Linux toolchain and the two dedicated
provider logins. It installs nothing, never runs against `agentic-flow` itself,
and does not push. Real `plan`, `build` and `verify --review` calls may consume
provider usage. Review each plan before approval.

Start an Ubuntu shell from PowerShell with `wsl -d Ubuntu`. Run the following in
**that Ubuntu shell**, not in PowerShell:

```sh
cd /mnt/d/work/agentic-flow
BIN="$HOME/.local/share/agentic-flow/m0/toolchain-22.23.5-2.1.332-0.172.0/bin"
flow() { "$BIN/node" /mnt/d/work/agentic-flow/dist/cli/index.js "$@"; }
RUN="manual-$(date +%Y%m%d-%H%M%S)"
"$BIN/node" scripts/m3-smoke/prepare.mjs "$RUN" claude codex
cd "$HOME/.local/share/agentic-flow/m3-smoke/runs/$RUN"
"$BIN/node" /mnt/d/work/agentic-flow/scripts/m3-smoke/probe.mjs "$PWD"
```

The probe makes no model call. All four advertised capabilities should be true
for each provider except `nativeHooks` and `mcpConfiguration`, which remain false.
It checks native readiness, not login entitlement. If the dedicated Codex login
is missing, from PowerShell run
`wsl -d Ubuntu -- sh /mnt/d/work/agentic-flow/scripts/m3-smoke/login-codex.sh`
and complete the provider's own login steps. Do not copy auth files or share codes.

Plan one small change and inspect the draft and approved check definitions:

```sh
flow plan 'Implement add(left, right) in math.mjs so the existing test.mjs passes. Propose exactly one implement task that owns only math.mjs and uses the approved node-test check.' --provider claude --id trial1
cat .flow/plans/trial1.json
cat .flow/config.json
flow approve trial1
flow build trial1 --provider codex
flow status trial1
flow verify trial1 --review --provider claude
flow status trial1
git status --short
git show --stat --format=fuller HEAD
```

The expected outcome is `complete`, two passing `node-test` evidence records,
one Flow commit changing only `math.mjs`, an empty `git status`, and a review
report at `.flow/reports/trial1-review.json`. A generated plan may name its task
differently; trust the inspected plan, not an assumed task id. If it lists
`human-review`, personally review each checklist item and run
`flow attest trial1 human-review --confirm` **before** final verification.

To exercise checkpoint recovery, make a **new** disposable run and substitute
the following for `flow build` after approving its plan. The helper uses the real
Codex adapter and deliberately stops only after it has saved the verified task
checkpoint. `--approve-live` is required because the helper makes a model call.

```sh
"$BIN/node" /mnt/d/work/agentic-flow/scripts/m3-smoke/interrupt-after-verified.mjs "$PWD" trial1 --approve-live
flow status trial1
flow resume trial1
flow verify trial1 --review --provider claude
```

After `resume`, the task should still show one attempt and the same commit.
`resume` does not call a provider when every task is already verified. For a
genuinely unfinished task, use `flow resume trial1 --provider codex` only after
checking that HEAD and the worktree match the checkpoint. A `blocked` response
is a stop to inspect; do not edit an approved plan or configuration and expect
the approval to remain valid. Start a new run for a changed plan or config.

For the reverse provider order, choose a fresh `RUN` value and prepare it with
`prepare.mjs "$RUN" codex claude`, then use Codex for `plan` and `verify --review`
and Claude for `build`. The controlled interruption helper above is specific to
the Codex build case. Native Windows provider execution and non-disposable
projects are outside the verified M3 smoke scope.
