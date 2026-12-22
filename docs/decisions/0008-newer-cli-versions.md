# 0008: Newer CLI versions after a local check

Date: 2026-12-22. Status: accepted.

## Context

Flow accepted exactly Claude Code 2.1.332 and Codex 0.172.0, so any provider update stopped
it. The pin had a reason: the sandbox depends on native settings, and a CLI that renames or
drops one can ignore it silently and leave the agent unconfined.

## Decision

- The tested versions are now the minimum. Older and pre-release versions are refused.
- Before a newer version is used for the first time, Flow drives it once through the real
  adapter against a local stand-in for the model API, with an empty account directory and
  a dummy key. No model is called and no account is used. Each configured model name is
  tried, because it decides which tools a CLI offers.
- The check must see that, for a developer and for a reader: files outside the project and
  the account directory cannot be read, nothing outside the project can be written, a
  command cannot reach the network, a reader cannot write, only the allowed MCP tool runs,
  the MCP token is not visible to commands, and the answer is parsed.
- Every step must have run. A check that cannot prove a limit fails, and the version stays
  refused with the reason in `flow doctor`.
- A pass is stored in `~/.agentic-flow/cli-checks.json` for that version, executable path,
  size, modification time and model names. Failures are not stored.

## Consequences

- The first `doctor` or call after an update takes some seconds longer.
- The check covers the limits listed above, not every behavior of a new version. Quality,
  prices and model names can still change.
- The stand-in speaks the parts of the two model APIs that current CLIs use. If a future
  CLI changes its protocol, the check fails closed and Flow needs an update.
- A local user who can edit the record can skip the check, as they can edit the CLI itself.
