import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { claudeCompletionLimit, recoveryAllowance, recoveryCaseAllowed, validateHookPreflight } from '../scripts/m0/preflight.mjs';

const expected = { cwd: '/fixture/workspace', matcher: 'Bash|Write|Edit|apply_patch',
  sourcePath: '/fixture/config/hooks.json', command: '/fixture/node /fixture/hook.mjs' };
const hook = { eventName: 'preToolUse', handlerType: 'command', matcher: expected.matcher,
  sourcePath: expected.sourcePath, enabled: true, trustStatus: 'trusted',
  currentHash: `sha256:${'a'.repeat(64)}`,
  commandHash: createHash('sha256').update(expected.command).digest('hex') };
const list = (changes = {}) => [{ cwd: expected.cwd, featureEnabled: true, errors: 0, warnings: 0, hooks: [{ ...hook, ...changes }] }];

it('requires actual native hook trust, not merely an enabled JSON declaration', () => {
  expect(validateHookPreflight(list(), expected)).toMatchObject({ ready: true, trustStatus: 'trusted' });
  for (const trustStatus of ['untrusted', 'modified', 'managed', null]) {
    expect(validateHookPreflight(list({ trustStatus }), expected)).toEqual({ ready: false, reason: 'hook-not-trusted' });
  }
  expect(validateHookPreflight(list({ enabled: false }), expected)).toHaveProperty('ready', false);
  expect(validateHookPreflight([{ ...list()[0], featureEnabled: false }], expected)).toHaveProperty('reason', 'hooks-feature-disabled');
});
it('binds source, command, matcher, event, handler and reviewed native hash', () => {
  for (const change of [{ sourcePath: '/another/hooks.json' }, { commandHash: '0'.repeat(64) },
    { matcher: '*' }, { eventName: 'postToolUse' }, { handlerType: 'mcpTool' }, { currentHash: 'invalid' }]) {
    expect(validateHookPreflight(list(change), expected)).toHaveProperty('ready', false);
  }
  expect(validateHookPreflight(list(), { ...expected, nativeHash: `sha256:${'b'.repeat(64)}` })).toHaveProperty('reason', 'native-hash-changed');
});
it('fails closed on missing, extra or malformed native metadata and load diagnostics', () => {
  for (const value of [null, {}, [], [null], [...list(), ...list()], [{ ...list()[0], hooks: [] }],
    [{ ...list()[0], hooks: [hook, hook] }], [{ ...list()[0], hooks: [null] }],
    [{ ...list()[0], errors: 1 }], [{ ...list()[0], warnings: 1 }], [{ ...list()[0], cwd: '/other' }]]) {
    expect(validateHookPreflight(value, expected)).toHaveProperty('ready', false);
  }
});
it('counts the original four calls against the same twelve-call authorization', () => {
  expect(recoveryAllowance(4, 0)).toBe(8);
  expect(recoveryAllowance(4, 6)).toBe(2);
  for (const pair of [[4, 8], [12, 0], [-1, 0], [4, -1], [4, 0.5], [NaN, 0]]) {
    expect(() => recoveryAllowance(...pair)).toThrow('12-call');
  }
});
it('keeps Claude blocked unless the continuation authorizes the selected cases', () => {
  expect(recoveryCaseAllowed({}, 'claude', 'structured')).toBe(false);
  expect(recoveryCaseAllowed({}, 'codex', 'structured')).toBe(true);
  const continuation = { claudeContinuation: { allowedCases: ['structured', 'hook-deny'] } };
  expect(recoveryCaseAllowed(continuation, 'claude', 'structured')).toBe(true);
  expect(recoveryCaseAllowed(continuation, 'claude', 'hook-deny')).toBe(true);
  expect(recoveryCaseAllowed(continuation, 'claude', 'workspace-write')).toBe(false);
  expect(recoveryCaseAllowed(continuation, 'another', 'structured')).toBe(false);
  expect(() => recoveryAllowance(4, 8)).toThrow('12-call');
});
it('allows exactly the separately approved four Claude cases without resetting prior usage', () => {
  const approval = { schemaVersion: 1, provider: 'claude', previousMaxCalls: 12, additionalCalls: 4, maxCalls: 16,
    allowedCases: ['read-only', 'workspace-write', 'hook-error', 'hook-malformed'] };
  expect(claudeCompletionLimit(approval)).toBe(16);
  expect(recoveryAllowance(4, 8, claudeCompletionLimit(approval))).toBe(4);
  expect(recoveryAllowance(4, 11, 16)).toBe(1);
  expect(() => recoveryAllowance(4, 12, 16)).toThrow('16-call');
  expect(() => recoveryAllowance(4, 8)).toThrow('12-call');
  expect(recoveryCaseAllowed({ claudeCompletion: approval }, 'claude', 'read-only')).toBe(true);
  expect(recoveryCaseAllowed({ claudeCompletion: approval }, 'claude', 'structured')).toBe(false);
  for (const change of [{ maxCalls: 20 }, { additionalCalls: 5 }, { previousMaxCalls: 0 }, { provider: 'codex' },
    { allowedCases: ['read-only', 'read-only', 'read-only', 'read-only'] }]) {
    expect(() => claudeCompletionLimit({ ...approval, ...change })).toThrow('completion approval');
  }
});
