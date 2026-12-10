---
name: review
description: Review a diff against its contract and risk and return structured, read-only findings.
---
# Review

Use to inspect a change without modifying it.

Prerequisites: the diff, the task contract and its risk level.

1. Read the contract first: acceptance criteria, owned paths and risk.
2. Read the diff. Confirm every changed path is owned by the task.
3. Check each acceptance criterion against the diff and the evidence.
4. Look for defects, missing tests, unsafe input handling, secrets and scope
   creep. Sensitive tasks deserve a closer look at trust boundaries.
5. Report each finding with severity (low, medium, high, critical), the file,
   the reason and the supporting evidence.
6. Leave out style preferences and anything you cannot support from the diff.
7. An empty findings list is valid.
8. Never write files.

Safe manual use: read the diff on a branch and record findings in the review
tool of your choice.
