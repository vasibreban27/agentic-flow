import { createHash } from 'node:crypto';

export function validateHookPreflight(entries, expected) {
  const blocked = reason => ({ ready: false, reason });
  if (!Array.isArray(entries) || entries.length !== 1) return blocked('invalid-hook-list');
  const entry = entries[0];
  if (!entry || typeof entry !== 'object') return blocked('invalid-hook-list');
  if (entry.featureEnabled !== true) return blocked('hooks-feature-disabled');
  if (entry.cwd !== expected.cwd || entry.errors !== 0 || entry.warnings !== 0
    || !Array.isArray(entry.hooks) || entry.hooks.length !== 1) return blocked('unexpected-hook-sources');
  const hook = entry.hooks[0];
  if (!hook || typeof hook !== 'object') return blocked('hook-definition-mismatch');
  if (hook.eventName !== 'preToolUse' || hook.handlerType !== 'command'
    || hook.matcher !== expected.matcher || hook.sourcePath !== expected.sourcePath
    || hook.commandHash !== createHash('sha256').update(expected.command).digest('hex')
    || typeof hook.currentHash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(hook.currentHash)) return blocked('hook-definition-mismatch');
  if (!hook.enabled) return blocked('hook-disabled');
  if (hook.trustStatus !== 'trusted') return blocked('hook-not-trusted');
  if (expected.nativeHash && hook.currentHash !== expected.nativeHash) return blocked('native-hash-changed');
  return { ready: true, reason: null, nativeHash: hook.currentHash, trustStatus: hook.trustStatus, featureEnabled: true };
}

export function recoveryAllowance(priorCalls, reservedCalls) {
  if (!Number.isSafeInteger(priorCalls) || priorCalls < 0 || priorCalls >= 12
    || !Number.isSafeInteger(reservedCalls) || reservedCalls < 0 || priorCalls + reservedCalls >= 12) {
    throw new Error('Approved 12-call session limit reached or invalid ledger');
  }
  return 12 - priorCalls - reservedCalls;
}

export function recoveryCaseAllowed(recovery, provider, kind) {
  if (provider === 'codex') return true;
  return provider === 'claude' && Array.isArray(recovery.claudeContinuation?.allowedCases)
    && recovery.claudeContinuation.allowedCases.includes(kind);
}
