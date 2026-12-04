import { expect, it } from 'vitest';
import { inspectHooks } from '../src/adapters/codex/readiness.js';
import { fakeRuntime, processResult } from './provider-helpers.js';
import { tempRoot } from './helpers.js';

it.each([
  { warnings: ['fixture'] }, { errors: ['fixture'] }, { hooks: 'invalid' }, { cwd: 'different' },
  { warnings: undefined }, { errors: undefined },
])('rejects native hook metadata errors and missing effective fields', async change => {
  const cwd = await tempRoot();
  const fake = fakeRuntime('codex', { override: async r => {
    if (r.args[0] !== 'app-server') return;
    r.onStdout?.(Buffer.from('{"id":1,"result":{}}\n'), () => {});
    r.onStdout?.(Buffer.from(JSON.stringify({ id: 2, result: { data: [{ cwd, hooks: [], warnings: [], errors: [], ...change }] } }) + '\n'), () => {});
    return processResult('', { reason: 'cancelled', cleanup: 'terminated' });
  } });
  expect(await inspectHooks(fake.runner, { executable: process.execPath, cwd, timeoutMs: 1000 }, [])).toEqual({ ready: false, nativeHooks: false });
});
it('blocks missing reviewed hooks, unknown enabled hooks and unverified server cleanup', async () => {
  const context = { executable: process.execPath, cwd: await tempRoot(), timeoutMs: 1000 };
  const missing = fakeRuntime('codex');
  expect((await inspectHooks(missing.runner, context, ['sha256:missing'])).ready).toBe(false);
  const unknown = fakeRuntime('codex', { hooks: [{ enabled: true, trustStatus: 'trusted', currentHash: 'unreviewed' }] });
  expect((await inspectHooks(unknown.runner, context, [])).ready).toBe(false);
  const disabled = fakeRuntime('codex', { hooks: [{ enabled: false }] });
  expect(await inspectHooks(disabled.runner, context, [])).toEqual({ ready: true, nativeHooks: false });
  const unverified = fakeRuntime('codex', { override: async r => {
    if (r.args[0] !== 'app-server') return;
    r.onStdout?.(Buffer.from('{"id":1,"result":{}}\n'), () => {});
    r.onStdout?.(Buffer.from(JSON.stringify({ id: 2, result: { data: [{ cwd: context.cwd, warnings: [], errors: [], hooks: [] }] } }) + '\n'), () => {});
    return processResult('', { reason: 'cancelled', cleanup: 'unverified' });
  } });
  expect((await inspectHooks(unverified.runner, context, [])).ready).toBe(false);
});
it('never accepts a hook response before initialization or an RPC error', async () => {
  for (const events of [
    [{ id: 2, result: { data: [] } }], [{ id: 1, error: { code: 1 } }], [{ id: 1 }],
    [{ id: 1, result: {} }, { id: 2, error: { code: 1 } }],
  ]) {
    const context = { executable: process.execPath, cwd: await tempRoot(), timeoutMs: 1000 };
    const fake = fakeRuntime('codex', { override: async r => {
      if (r.args[0] !== 'app-server') return;
      for (const event of events) r.onStdout?.(Buffer.from(JSON.stringify(event) + '\n'), () => {});
      return processResult('', { reason: 'cancelled', cleanup: 'terminated' });
    } });
    expect((await inspectHooks(fake.runner, context, [])).ready).toBe(false);
  }
});
