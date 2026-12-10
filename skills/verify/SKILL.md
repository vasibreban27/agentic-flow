---
name: verify
description: Check that changed paths meet the task checks and report deterministic evidence.
---
# Verify

Use after a task is built to confirm it with checks rather than opinion.

Prerequisites: the list of changed paths and the checks the task names.

1. List the changed paths and confirm each is owned by the task.
2. Run each configured check exactly as defined. Do not invent commands.
3. Record the outcome of each check: pass, fail or error, with the exit code or
   metric value.
4. A manual check needs a person to confirm every checklist item; never mark it
   passed on their behalf.
5. If a check fails, report the failing output excerpt and stop; do not retry
   with different commands.
6. Optionally request a review for risky or sensitive changes.
7. Return the evidence records and an overall result.

Safe manual use: run the same checks locally and keep their output.
