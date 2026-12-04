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

export function recoveryAllowance(priorCalls, reservedCalls, maxCalls = 12) {
  if (![12, 16].includes(maxCalls) || !Number.isSafeInteger(priorCalls) || priorCalls < 0 || priorCalls >= maxCalls
    || !Number.isSafeInteger(reservedCalls) || reservedCalls < 0 || priorCalls + reservedCalls >= maxCalls) {
    throw new Error(`Approved ${maxCalls}-call session limit reached or invalid ledger`);
  }
  return maxCalls - priorCalls - reservedCalls;
}

export function recoveryCaseAllowed(recovery, provider, kind) {
  if (provider === 'codex') return true;
  return provider === 'claude' && [recovery.claudeContinuation?.allowedCases, recovery.claudeCompletion?.allowedCases]
    .some(allowed => Array.isArray(allowed) && allowed.includes(kind));
}

export function claudeCompletionLimit(approval) {
  const required = ['read-only', 'workspace-write', 'hook-error', 'hook-malformed'];
  if (approval?.schemaVersion !== 1 || approval.provider !== 'claude' || approval.previousMaxCalls !== 12
    || approval.additionalCalls !== 4 || approval.maxCalls !== 16 || !Array.isArray(approval.allowedCases)
    || approval.allowedCases.length !== required.length || !required.every(kind => approval.allowedCases.includes(kind))) {
    throw new Error('Invalid four-call Claude completion approval');
  }
  return approval.maxCalls;
}
