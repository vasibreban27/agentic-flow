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

Bound each authorized run to one attempt per provider/case and the entire session to at most 12 calls,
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

## Recovery decision: verify native readiness before dispatch

An enabled JSON declaration did not mean the runtime admitted the hook: native
`hooks/list` reported it untrusted. Persist the user's existing review only for
the exact unchanged declaration through the native config API. Do not ship
automatic trust writes or a bypass option. The inspector sends only initialization
and read-only hook-list requests and checks the global feature state.

Gate every Codex live probe on its expected native source/command/matcher/event,
enabled/trusted state and declaration hash before reserving a model call. Preserve
failed evidence; an explicitly authorized recovery registers one new fixture root
against the original session's reservations. Six reruns plus the original four
remain within the original 12-call cap. Native hook errors/malformed responses
were observed to fail open; this limitation must inform later adapter/safety work,
without implementing it prematurely. Claude stays blocked in this recovery.

## Claude continuation under the same cap

The user later confirmed a different Claude login and authorized use of the two
remaining calls. Record a scoped continuation receipt in the existing recovery
manifest for `structured` and `hook-deny` only. Keep all prior evidence and the
same 12-call session cap. Serialize check/reservation/dispatch with an exclusive
run lock across providers, and close the original dispatch path after recovery
registration. A successful login is distinct from validated model output or
sandbox behavior. Both selected Claude cases passed; untested sandbox boundaries
and hook failure modes remain M0 gates after the allowance is exhausted.

## Explicit supplemental approval to finish M0

On 2026-12-04, the user approved the four remaining Claude probes. Keep the original
12-call history intact and add a separate receipt for four named Claude cases,
raising the cumulative cap to 16 only when that receipt exactly matches the
manifest. Preserve the dispatch lock, provider/case restriction and failure gates.
The read-only/workspace probes passed; deliberate hook errors/malformed responses
failed open. M0 is complete with that limitation documented. M2 preparation is a
bounded implementation/test handoff; real adapters are not added by this decision.
