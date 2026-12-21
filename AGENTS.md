# Agentic Flow

Follow `docs/AGENTIC_FLOW_MVP.md`; current implementation scope is M5.
Keep core provider-neutral and orchestration deterministic. Use fake providers
and disposable repositories for tests. Never read credentials or bypass permissions.
Ask before dependency installation or live model calls. Preserve user configuration.
Do not push, commit unrelated user work, or implement later milestones without instruction.
Run `npm run check`; regenerate schemas with `npm run schemas` after contract changes.
Report unverified provider/platform behavior honestly.
M0–M4 are complete. Follow `docs/m5-plan.md`, ADRs 0004 and 0005, and `docs/provider-compatibility.md`.
Do not implement anything after M5 until explicitly requested.
