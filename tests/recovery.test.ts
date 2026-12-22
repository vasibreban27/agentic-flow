import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TaskFailure } from '../src/core/contracts/schemas.js';
import { git } from './helpers.js';
import { report, review, setup } from './recovery-helpers.js';

describe('retry after a failed attempt', { timeout: 120_000 }, () => {
  it('tells the agent why the check failed and continues on its own changes', async () => {
    const h = await setup(async (request, call, write) => { await write(call === 1 ? 'bad\n' : 'good\n'); return report(request.taskId); });
    expect(await h.flow('build', 'demo', '--provider', 'claude')).toMatchObject({
      status: 'blocked', stop: { reason: 'blocked', taskId: 'T1' }, failure: '.flow/reports/demo-failure.json' });
    const failure = await h.store.read('reports/demo-failure.json') as TaskFailure;
    expect(failure).toMatchObject({ taskId: 'T1', attempt: 1, check: { id: 'unit', stdout: 'ran 1 test\n' } });
    expect(JSON.stringify(failure)).not.toContain('synthetic123');
    expect(h.requests[0]!.prompt).not.toContain('# Previous attempt');
    expect(await h.flow('context', 'demo', 'T1')).toMatchObject({ prompt: expect.stringContaining('# Previous attempt') });

    expect(await h.flow('resume', 'demo', '--provider', 'claude')).toMatchObject({ status: 'built' });
    const { prompt } = h.requests[1]!;
    expect(prompt).toContain('Attempt 1 of this task failed. Its changes are still in the working tree');
    expect(prompt).toContain('expected good, got bad');
    expect(prompt).not.toContain('synthetic123');
    expect(await git(h.root, ['status', '--porcelain'])).toBe('');
  });

  it('refuses changes somebody edited, and says so when they were discarded', async () => {
    const h = await setup(async (request, call, write) => { await write(call === 1 ? 'bad\n' : 'good\n'); return report(request.taskId); });
    await h.flow('build', 'demo', '--provider', 'claude');
    await h.write('edited by a person\n');
    await expect(h.flow('resume', 'demo', '--provider', 'claude')).rejects.toThrow('clean working tree');
    await h.write('bad\n');
    await h.write('stray\n', 'stray.txt');
    await expect(h.flow('resume', 'demo', '--provider', 'claude')).rejects.toThrow('clean working tree');
    expect(h.requests).toHaveLength(1);
    await git(h.root, ['clean', '-fdq']);
    expect(await h.flow('resume', 'demo', '--provider', 'claude')).toMatchObject({ status: 'built' });
    expect(h.requests[1]!.prompt).toContain('Its changes are not in the working tree');
    expect(h.requests[1]!.prompt).toContain('expected good, got bad');
  });

  it('passes on a reported failure, but does not continue on unchecked changes', async () => {
    const h = await setup(async (request, call, write) => {
      if (call === 1) { await write('partial\n'); return report(request.taskId, { outcome: 'failed', summary: 'helper is missing' }); }
      await write('good\n');
      return report(request.taskId);
    });
    await h.flow('build', 'demo', '--provider', 'claude');
    await expect(h.flow('resume', 'demo', '--provider', 'claude')).rejects.toThrow('clean working tree');
    await git(h.root, ['clean', '-fdq']);
    expect(await h.flow('resume', 'demo', '--provider', 'claude')).toMatchObject({ status: 'built' });
    expect(h.requests[1]!.prompt).toContain('helper is missing');
  });
});

describe('review after a retry', { timeout: 120_000 }, () => {
  it.each([[1, true], [0, false]])('passes on the corrected check failure only when there was one (%i failed)', async (failures, told) => {
    const h = await setup(async (request, call, write) => {
      if (request.role === 'reviewer') return review();
      await write(call <= failures ? 'bad\n' : 'good\n');
      return report(request.taskId);
    });
    await h.flow('build', 'demo', '--provider', 'claude');
    if (failures > 0) await h.flow('resume', 'demo', '--provider', 'claude');
    expect(await h.flow('verify', 'demo', '--review', '--provider', 'claude')).toMatchObject({ status: 'complete' });
    const { prompt } = h.requests.at(-1)!;
    expect(prompt.includes('# Corrected check failure')).toBe(told);
    expect(prompt.includes('expected good, got bad')).toBe(told);
  });
});

describe('default provider', { timeout: 120_000 }, () => {
  it('is used when --provider is omitted, and an explicit one wins', async () => {
    const h = await setup(async (request, _call, write) => {
      if (request.role === 'reviewer') return review();
      await write('good\n');
      return report(request.taskId);
    }, { config: { defaultProvider: 'codex' } });
    expect(await h.flow('build', 'demo')).toMatchObject({ status: 'built' });
    expect(await h.flow('verify', 'demo', '--review', '--provider', 'claude')).toMatchObject({ status: 'complete' });
    expect(new Set(h.providers.slice(0, 1))).toEqual(new Set(['codex']));
    expect(h.providers.at(-1)).toBe('claude');
  });

  it('never implies the fake provider, and must be configured before it is set', async () => {
    const h = await setup(() => ({}));
    for (const args of [['build', 'demo'], ['plan', 'Goal', '--id', 'other'], ['review'], ['debug', 'x', '--id', 'other']]) {
      await expect(h.flow(...args), args.join(' ')).rejects.toThrow('flow configure default');
    }
    await expect(h.flow('resume', 'demo')).rejects.toThrow('Resume needs --provider');
    expect(h.requests).toHaveLength(0);
    await expect(h.flow('configure', 'default', 'claude')).rejects.toThrow('not configured');
    await expect(h.flow('configure', 'default', 'other')).rejects.toThrow('Usage: flow configure');
    const root = path.resolve(h.root);
    await h.flow('configure', 'provider', 'claude', '--executable', path.join(root, 'claude'), '--config-directory', path.join(root, 'cfg'), '--model', 'm');
    expect(await h.flow('configure', 'default', 'claude')).toMatchObject({ configured: 'defaultProvider' });
    expect(await h.store.read('config.json')).toMatchObject({ defaultProvider: 'claude' });
  });
});
