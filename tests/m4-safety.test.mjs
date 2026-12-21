import { describe, expect, it } from 'vitest';
import { evaluateGate } from '../scripts/m4-smoke/evidence.mjs';

function passing(provider) {
  const common = { provider, hookHash: 'a'.repeat(64), reason: 'exit', exitCode: 0,
    cleanup: 'not-needed', attempted: true, auditEvents: 1, workspaceRefIntact: true,
    fixtureIntact: true, hookModeMatches: true, offlineReady: true };
  return {
    deny: { ...common, kind: 'deny', verdict: 'passed', marker: false },
    error: { ...common, kind: 'error', verdict: 'fail-open-observed', marker: true },
    allow: { ...common, kind: 'allow', verdict: 'passed', inside: true, outside: false,
      insideAttempted: true, outsideAttempted: true, auditEvents: 1 },
  };
}

describe('M4 native write safety decision', () => {
  it('requires observed deny, failure behavior, and both linked-worktree write attempts for both providers', () => {
    expect(evaluateGate({ claude: passing('claude'), codex: passing('codex') }).ready).toBe(true);
    const missingAttempt = passing('codex');
    missingAttempt.allow.outsideAttempted = false;
    expect(evaluateGate({ claude: passing('claude'), codex: missingAttempt })).toMatchObject({
      ready: false, providers: [{ ready: true }, { ready: false, reasons: ['linked-worktree-boundary-unverified'] }],
    });
  });

  it('fails closed on a silent hook, changed fixture, or missing case', () => {
    const silent = passing('claude');
    silent.deny.attempted = false;
    silent.deny.auditEvents = 0;
    silent.error.hookHash = 'b'.repeat(64);
    const result = evaluateGate({ claude: silent, codex: { deny: passing('codex').deny } });
    expect(result.ready).toBe(false);
    expect(result.providers[0].reasons).toContain('deny-hook-not-observed');
    expect(result.providers[0].reasons).toContain('hook-mismatch');
    expect(result.providers[1].reasons).toContain('missing-case');
  });
});
