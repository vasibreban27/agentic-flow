import { describe, expect, it } from 'vitest';
import { exitCodeFor } from '../src/cli/exit-code.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import { startFix } from '../src/core/workflow/transitions.js';
import { readJournal, saveState } from '../src/infrastructure/filesystem/journal.js';
import { git, testNow } from './helpers.js';
import type { Reply } from './helpers.js';
import { finding, report, review, setup } from './recovery-helpers.js';

describe('flow fix', { timeout: 120_000 }, () => {
  // The reviewer objects until the developer has written the fixed text.
  const crew = (fix: (request: AgentRequest, write: (text: string, file?: string) => Promise<void>) => Promise<Reply>) => {
    let fixed = false;
    return async (request: AgentRequest, _call: number, write: (text: string, file?: string) => Promise<void>) => {
      if (request.role === 'reviewer') return fixed ? review(finding('low')) : review(finding('high'), finding('low'));
      if (request.taskId !== 'review-fix') { await write('good\n'); return report(request.taskId); }
      const reply = await fix(request, write);
      fixed = true;
      return reply;
    };
  };
  const rejected = async (h: Awaited<ReturnType<typeof setup>>) => {
    await h.flow('build', 'demo', '--provider', 'claude');
    expect(await h.flow('verify', 'demo', '--review', '--provider', 'claude'))
      .toMatchObject({ status: 'blocked', stop: { reason: 'decision' }, next: 'flow fix demo' });
  };

  it('repairs blocking findings in the approved scope and needs a new review', async () => {
    const h = await setup(crew(async (request, write) => { await write('good and fixed\n'); return report(request.taskId); }));
    await rejected(h);
    const result = await h.flow('fix', 'demo', '--provider', 'codex');
    expect(result).toMatchObject({ status: 'built', stop: null, next: 'flow verify demo --review' });
    const request = h.requests.at(-1)!;
    expect(request).toMatchObject({ taskId: 'review-fix', role: 'developer', access: 'workspace-write' });
    expect(request.prompt).toContain('high review finding in src/one.ts: division by zero');
    expect(request.prompt).not.toContain('low review finding');
    expect((await h.log())[0]).toBe('flow(demo/review-fix): Fix blocking review findings');
    await expect(h.flow('verify', 'demo')).rejects.toThrow('needs a new review');
    expect(await h.flow('verify', 'demo', '--review', '--provider', 'claude')).toMatchObject({ status: 'complete' });
    expect((await readJournal(h.store, 'demo')).map(item => item.event)).toEqual(expect.arrayContaining(['start-fix', 'finish-fix']));
    expect(await h.flow('usage', 'demo')).toMatchObject({ calls: 4 });
  });

  it('allows only the configured number of rounds', async () => {
    const stubborn = async (request: AgentRequest, call: number, write: (text: string) => Promise<void>) => {
      if (request.role === 'reviewer') return review(finding('critical'));
      await write(`good ${call}\n`);
      return report(request.taskId);
    };
    const h = await setup(stubborn);
    await rejected(h);
    await h.flow('fix', 'demo', '--provider', 'claude');
    const again = await h.flow('verify', 'demo', '--review', '--provider', 'claude');
    expect(again).toMatchObject({ status: 'blocked', stop: { reason: 'decision' } });
    expect(again).not.toHaveProperty('next');
    await expect(h.flow('fix', 'demo', '--provider', 'claude')).rejects.toThrow('No review fix round is left');

    const off = await setup(stubborn, { execution: { maxReviewFixRounds: 0 } });
    await off.flow('build', 'demo', '--provider', 'claude');
    expect(await off.flow('verify', 'demo', '--review', '--provider', 'claude')).not.toHaveProperty('next');
    await expect(off.flow('fix', 'demo', '--provider', 'claude')).rejects.toThrow('0 of 0 used');
    expect(off.requests).toHaveLength(2);
  });

  it('stops on a failed check or an out-of-scope file, and commits nothing', async () => {
    for (const [reason, text, file] of [['limit', 'broken\n', 'src/one.ts'], ['scope', 'x\n', 'src/other.ts']] as const) {
      const h = await setup(crew(async (request, write) => { await write(text, file); return report(request.taskId); }));
      await rejected(h);
      const before = await h.log();
      const result = await h.flow('fix', 'demo', '--provider', 'claude');
      expect(result).toMatchObject({ status: 'blocked', stop: { reason }, commit: null });
      expect(exitCodeFor('fix', result)).toBe(2);
      expect(await h.log()).toEqual(before);
      await expect(h.flow('verify', 'demo', '--review', '--provider', 'claude')).rejects.toThrow('built plan');
      await expect(h.flow('resume', 'demo', '--provider', 'claude')).rejects.toThrow();
    }
  });

  it('keeps the round when the provider call changed nothing', async () => {
    let calls = 0;
    const h = await setup(async (request, _call, write) => {
      if (request.role === 'reviewer') return review(finding('high'));
      if (request.taskId === 'review-fix' && (calls += 1) === 1) return { status: 'failed', errorCode: 'RATE_LIMIT' };
      await write(request.taskId === 'review-fix' ? 'good and fixed\n' : 'good\n');
      return report(request.taskId);
    });
    await rejected(h);
    expect(await h.flow('fix', 'demo', '--provider', 'claude')).toMatchObject({
      status: 'blocked', stop: { reason: 'decision', detail: expect.stringContaining('RATE_LIMIT') } });
    expect(await h.flow('fix', 'demo', '--provider', 'claude')).toMatchObject({ status: 'built' });
  });

  it('refuses without a blocking review, or without calls left for the new review', async () => {
    const h = await setup(crew(async request => report(request.taskId)), { execution: { maxAgentCalls: 3 } });
    await expect(h.flow('fix', 'demo', '--provider', 'claude')).rejects.toThrow('Nothing to fix');
    await rejected(h);
    await expect(h.flow('fix', 'demo', '--provider', 'claude')).rejects.toThrow('A fix needs two calls');
    expect(h.requests).toHaveLength(2);
  });

  it('recovers a fix commit made just before a crash, and refuses one outside the scope', async () => {
    for (const file of ['src/one.ts', 'src/other.ts']) {
      const h = await setup(crew(async request => report(request.taskId)));
      await rejected(h);
      await saveState(h.store, 'demo', startFix(await h.state(), h.plan, testNow));
      await h.write('good and fixed\n', file);
      await git(h.root, ['add', file]);
      await git(h.root, ['commit', '-m', 'flow(demo/review-fix): Fix', '-m', 'Flow-Plan: demo\nFlow-Task: review-fix']);
      if (file === 'src/other.ts') {
        await expect(h.flow('resume', 'demo')).rejects.toThrow('out-of-scope path');
      } else {
        await expect(h.flow('resume', 'demo')).rejects.toThrow('needs a new review');
        expect(await h.state()).toMatchObject({ status: 'built', expectedHead: await git(h.root, ['rev-parse', 'HEAD']) });
      }
    }
  });
});
