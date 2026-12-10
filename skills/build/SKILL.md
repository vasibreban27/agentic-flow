---
name: build
description: Implement a single approved software task within its assigned scope.
---
# Build

Use when one approved task contract is ready to be implemented.

Prerequisites: a clean working tree, the task contract (id, title, kind, owned
paths, readFirst, acceptance criteria, checks) and the project instructions.

1. Read the files in readFirst, then only what else the task needs.
2. Follow repository conventions and the project instructions.
3. Change only the owned paths. Do not modify workflow state or configuration.
4. Implement the smallest change that meets every acceptance criterion.
   - implement: code and tests.
   - docs: documentation only.
   - experiment: the measured change and the file the metric is read from.
5. Do not push, merge, commit, switch branches or install dependencies.
6. Stop and report a blocker if the task needs a path it does not own or a
   decision you cannot make.
7. Return the structured task report with evidence for each criterion and any
   concerns.

Safe manual use: work on a branch, keep the diff inside the owned paths and
run the task's checks before committing.
