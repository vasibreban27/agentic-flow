import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { recoveryAllowance, validateHookPreflight } from '../scripts/m0/preflight.mjs';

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
