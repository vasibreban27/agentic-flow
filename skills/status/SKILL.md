---
name: status
description: Report the local workflow checkpoint as deterministic text without invoking a model.
---
# Status

Use to see where a plan stands. It needs no model call.

Prerequisites: a stored plan and its state checkpoint.

1. Read the stored state for the plan id.
2. Report the plan status, each task's status and attempts, and the commit of
   each verified task.
3. Report the stop reason and detail if the plan is blocked.
4. Report recorded evidence and attestations.
5. Report whether the current HEAD matches the expected commit.
6. Change nothing: no repair, no retry, no state writes.

Safe manual use: read the state file and journal under the Flow directory
without editing them.
