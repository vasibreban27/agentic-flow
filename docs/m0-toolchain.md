# M0 toolchain observations

Historical initial inventory below. The approved Linux setup has since been
installed and verified; see [current M0 follow-up](m0-followup.md). Live gates
are closed for the tested M0 matrix on 2026-12-04 after four additionally approved
Claude probes. Both providers enforce the tested boundaries and explicit denial;
both demonstrated fail-open hook errors. The follow-up preserves all prior evidence
and explains the remaining later-milestone limitations.

Observed 2026-11-29 (Europe/Bucharest) in the Codex desktop Windows session.

| Component | Observed version/result | Meaning |
| --- | --- | --- |
| Node | 22.13.1 | Meets the foundation's minimum |
| npm | 10.9.2 | Dependency resolution required exact direct versions |
| Git | 2.45.1.windows.1 | Disposable repository fixtures available |
| Claude Code | 2.1.81 | Version/help commands succeeded |
| Codex CLI | 0.171.0-alpha.13.2 | Version/help succeeded with temp-directory permission warnings |
| WSL | Sandbox: `Wsl/E_ACCESSDENIED`; approved host probe: Ubuntu, WSL2 | Host available; Linux Node/provider toolchain unavailable |
| WSL Git | 2.43.0 | Linux Git is installed |
| WSL Node/npm | `node: Permission denied`; npm resolves under Windows Program Files | No usable Linux Node runtime found |
| WSL providers | `command -v claude` / `command -v codex` returned no path | No Linux provider CLIs found in the inspected PATH |
| Repository | Empty `main`, supplied spec staged, GitHub origin configured | Plans require an initial commit |

No credentials, auth stores, global provider configuration or raw transcripts were
read. Version/help output was inspected; it is not proof of authenticated access
or security enforcement. Provider invocations were limited to help/version.

## Advertised interfaces and drift

Claude local help exposes `-p`, JSON/stream-JSON output, `--json-schema`,
`--permission-mode`, `--tools`, `--strict-mcp-config` and `--setting-sources`.
Its permission modes include `plan`; these are not equivalent to a verified
read-only host sandbox. Local help did not expose the specification's suggested
`--max-turns`; verify installed behavior before using it in M2.

Codex local `exec --help` exposes stdin prompts, `--json`, `--output-schema`,
`--output-last-message`, `--sandbox read-only|workspace-write`, `--ephemeral`,
`--ignore-user-config` and `--ignore-rules`. Approval options appear in top-level
help; placement/behavior needs a real installed-version fixture. The alpha CLI
reports access-denied warnings creating/cleaning its own temporary aliases.
No permission-bypass flags were used.

Official documentation was inspected alongside local help:

- [Claude CLI reference](https://code.claude.com/docs/en/cli-reference)
- [Claude hooks reference](https://code.claude.com/docs/en/hooks)
- [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive)
- [Codex hooks](https://developers.openai.com/codex/hooks)
- [Zod JSON Schema export](https://zod.dev/json-schema)

Documentation may describe newer versions than these installations. Local help
establishes advertised syntax only; fixture/live behavior is the compatibility gate.

## Open M0 gates

No structured model calls were made and no hooks installed. Paid calls need
explicit approval under specification section 17; approval has only been given
for development dependencies. The following remain unverified for both providers:

1. Authenticated structured output and actual usage envelope.
2. Enforced read-only/workspace-write access on a supported disposable runtime.
3. Harmless native hook denial and hook-error failure behavior.
4. Isolation of inherited MCP/config and actual process-tree cancellation.

Next: install/verify Linux Node and provider CLIs in Ubuntu WSL2 with separate
authorization, prepare reviewed
no-tool structured smoke prompts and harmless security fixtures, obtain live-call
approval, and record observations per provider. Do not enable write execution
based on this report. **M0 live exit gate is open; M1 is independently testable.**
