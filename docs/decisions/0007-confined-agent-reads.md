# 0007: Agents read only the project and named directories

Date: 2026-12-22. Status: accepted.

## Context

A live trial showed a developer agent using a rule that was written only in a file outside
the project. Probes confirmed that both pinned providers let sandboxed commands read every
file the user can read: the home directory, Windows drives under `/mnt` and, for Codex, its
own account directory. Anything read can reach the model provider.

## Decision

- Claude runs with `permissions.blockReadsOutsideWorkingDirectories`. Codex runs with a
  permission profile (`permissions.flow`) instead of `--sandbox`: system files, the
  workspace and the Codex package are readable, and the account directory is denied.
- `execution.readablePaths` names extra directories, such as a virtual environment that a
  check uses. They are readable, never writable. Flow refuses the filesystem root, a home
  directory, a directory that contains the project and anything that overlaps a provider
  account directory, also when a symlink leads there.
- In a linked worktree the primary repository's `.git` and the `worktreeLinks` directories
  are readable. The rest of the primary checkout is not.
- Codex readiness runs a command under that exact profile and blocks when the account
  directory is still readable. `flow doctor` names checks whose tool agents cannot start.

## Consequences

- System files such as `/etc` and `/usr` stay readable. For commands, the Claude setting is
  documented for the home directory and `/mnt`, so do not rely on it for `/tmp` or `/srv`.
- Checks run by Flow are not sandboxed and are not affected.
- An agent that cannot start a check's tool finishes the task and Flow runs the check.
- Agents can no longer write into linked dependency directories.
- The Codex documentation marks permission profiles as beta. The version pin and the
  readiness command guard against a change.
