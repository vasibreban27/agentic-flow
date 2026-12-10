---
name: debug
description: Turn a reproduction and the expected behavior into a minimal bugfix plan with a regression test.
---
# Debug

Use when behavior differs from what is expected and the cause is unknown.

Prerequisites: a reproduction (steps or a failing test) and the expected result.

1. Reproduce the problem. If you cannot, report what you tried and stop.
2. State the expected and the observed behavior in one sentence each.
3. Form hypotheses and test them one at a time with the cheapest observation.
4. Identify the smallest change that fixes the confirmed cause.
5. Plan a regression test that fails before the fix and passes after it.
6. Keep unrelated cleanup out of the fix.
7. Return the plan: the cause, the owned paths, the test and the checks.

Safe manual use: write the failing test first, then fix, on a branch.
