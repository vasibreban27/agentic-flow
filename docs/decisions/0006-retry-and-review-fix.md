# 0006: Informed retries and one review fix round

Date: 2026-12-22. Status: accepted.

## Context

`flow resume` started a second attempt without saying why the first one failed, and it
needed a clean tree, so the first attempt's work had to be discarded. A blocking review
finding ended the plan, although the configuration had `maxReviewFixRounds`.

## Decision

- When a task stops, Flow stores the reason and the redacted end of the failed check's
  output in `.flow/reports/<plan-id>-failure.json`. The next attempt of that task gets
  it as a required prompt section, marked as untrusted data.
- After a failed check, `resume` accepts the dirty tree only if its content is exactly
  what Flow recorded. Scope, protected paths and checks are applied again to all of it.
  After any other failure the tree must be clean, because its scope was not checked.
- `flow fix` is a separate command. A person runs it, so it counts as the decision a
  `decision` stop asks for. It may touch only paths the approved plan owns, runs all its
  process checks, makes one commit and returns the plan to `built`.
- After a fix, `verify` requires a new review of the whole plan diff. The number of
  rounds is limited by `maxReviewFixRounds` (0 or 1). A call that changed nothing, such
  as a rate limit, does not use up the round; `maxAgentCalls` still counts it.

## Consequences

- States written before this change stay valid: `reviewFixes` is optional.
- A failed fix ends the plan. The changes stay in the tree for inspection.
- Parallel waves still have no second attempt; they stop for inspection as before.
- A crash during a fix, before its commit, uses up the round.
