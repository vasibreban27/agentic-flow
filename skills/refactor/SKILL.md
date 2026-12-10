---
name: refactor
description: Plan a restructuring that preserves observable behavior, backed by existing or new tests.
---
# Refactor

Use to improve structure without changing what the code does.

Prerequisites: a description of the current behavior and the target structure.

1. Describe the current observable behavior and how it is tested.
2. If behavior is not covered, plan characterization tests first.
3. Break the change into small steps that each keep the tests passing.
4. Give each step the paths it owns; avoid overlapping ownership.
5. Do not mix behavior changes, renames of public interfaces or dependency
   upgrades into a refactor unless the goal requires them.
6. Define the checks that show behavior is unchanged.
7. Return the plan in the requested structure.

Safe manual use: commit after each step so any step can be reverted alone.
