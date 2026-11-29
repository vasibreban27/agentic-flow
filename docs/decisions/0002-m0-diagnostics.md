# ADR 0002: Isolate M0 diagnostics from application adapters

Status: accepted. Date: 2026-11-29.

## Decision

Keep version-specific setup, harmless marker probes and hooks in `scripts/m0/`.
They use the built shared process runner, but do not register providers in Flow
or introduce M2 orchestration. Setup and live calls each need explicit approval.

Use a versioned user-local prefix on WSL's Linux filesystem. Verify Node's pinned
archive checksum and Claude's signed manifest/key fingerprint/binary checksum.
Install Codex in a dedicated locked npm directory with scripts disabled. Bootstrap
with Ubuntu's existing Python, avoiding a remote installer script or a Node
requirement before Node is installed. Python 3.12+ is now a documented test
prerequisite, provisioned in CI; no new application dependency is needed.

Use dedicated provider config directories and native login flows. Never read or
move auth files. The M0 hook stays outside users' normal configuration and retains
Codex's native trust gate. A passing fixture does not prove runtime denial:
require observed hook invocation and independent marker evidence.

Bound the approved live session to one attempt per provider/case, at most 12 calls,
90 seconds per call, bounded capture and sanitized evidence. Preserve failures;
never retry or substitute providers after auth/policy errors. Check authentication
and offline evidence before reservation. Manifests are locally controlled diagnostic
artifacts, not an API for untrusted callers.

## Consequences

The spike documents version drift without prematurely implementing adapters.
Login and hook review remain manual; paid-call approval does not establish login.
Security/usage support remains unverified until observed. Windows tools and shell
profiles are preserved. Linux tests also exposed an empty-stdin EPIPE race; fix it
in the shared runner without masking errors when real input is supplied.
