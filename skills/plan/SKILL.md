---
name: plan
description: Turn a goal and a compact project profile into a schema-valid plan of small, checkable tasks.
---
# Plan

Use when a goal must be split into tasks before any code is written.

Prerequisites: a clear goal and a project profile (modules, CI, instructions).

1. Restate the goal in one sentence and list what is out of scope.
2. Read the project instructions and the profile. Do not infer a framework or a
   command from a manifest alone.
3. Split the work into the fewest tasks that can be built and verified alone.
4. Give each task a kind: implement for code, docs for documentation, spike for
   a throwaway investigation, experiment for a measured trial, ops for
   operational changes.
5. For each task list the owned paths, the files to read first, acceptance
   criteria that a check or a person can verify, and its checks.
6. Order tasks by dependency. Never give two tasks the same path.
7. Record decisions that are not obvious, with a rationale.
8. Return the plan in the requested structure and nothing else.

Safe manual use: write the same list by hand and review it before building.
