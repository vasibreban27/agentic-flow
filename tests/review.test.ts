import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import type { AgentRequest } from '../src/core/contracts/adapter.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { readReviewDiff } from '../src/infrastructure/git/review-diff.js';
import { fixtureRepo, git, scriptedAdapter } from './helpers.js';
import type { Reply } from './helpers.js';

const put = async (root: string, file: string, text: string) => {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text);
};
const answer = (request: AgentRequest, findings: unknown[] = []): Reply => ({ output: { schemaVersion: 1, taskId: request.runId, findings } });
async function setup() {
  const root = await fixtureRepo();
  await runCli(['init'], root);
  await put(root, 'src/a.ts', 'one\n');
  await git(root, ['add', '.']);
  await git(root, ['commit', '-m', 'a']);
  const requests: AgentRequest[] = [];
  const review = (respond: (request: AgentRequest) => Reply | Promise<Reply>, ...options: string[]) =>
    runCli(['review', '--provider', 'claude', ...options], root, { adapter: () => scriptedAdapter(request => respond(request), requests) }) as Promise<{ id: string; report: string }>;
  const reports = () => readdir(path.join(root, '.flow/reports')).catch(() => []);
  return { root, requests, review, reports };
}

describe('flow review', { timeout: 120_000 }, () => {
  it('reviews tracked changes read-only, without a plan, and stores the report', async () => {
    const h = await setup();
    await put(h.root, 'src/a.ts', 'two\n');
    await put(h.root, 'src/new.ts', 'untracked\n');
    const finding = { severity: 'high', file: 'src/a.ts', reason: 'wrong', evidence: '+two' };
    const result = await h.review(request => answer(request, [finding]));
    expect(result).toMatchObject({
      source: 'working-tree', files: ['src/a.ts'], untracked: ['src/new.ts'], excluded: [], truncated: false,
      counts: { high: 1, low: 0 }, blocking: true, findings: [finding],
    });
    const request = h.requests[0]!;
    expect(request).toMatchObject({ role: 'reviewer', access: 'read-only', taskId: 'review', runId: result.id });
    expect(request.prompt).toContain('+two');
    expect(request.prompt).toContain('There is no task contract');
    expect(await new JsonStore(h.root).read(result.report.replace('.flow/', ''))).toMatchObject({ scope: { source: 'working-tree' }, report: { findings: [finding] } });
    expect(await runCli(['usage', result.id], h.root)).toMatchObject({ calls: 1, phases: { review: 1 } });
  });

  it('reviews the commits since the fork point and leaves uncommitted work out', async () => {
    const h = await setup();
    const fork = await git(h.root, ['rev-parse', 'HEAD']);
    await git(h.root, ['checkout', '-q', '-b', 'topic']);
    await put(h.root, 'src/b.ts', 'topic\n');
    await git(h.root, ['add', '.']);
    await git(h.root, ['commit', '-m', 'topic']);
    await git(h.root, ['checkout', '-q', 'fixture']);
    await put(h.root, 'src/base-only.ts', 'base\n');
    await git(h.root, ['add', '.']);
    await git(h.root, ['commit', '-m', 'base moved']);
    await git(h.root, ['checkout', '-q', 'topic']);
    await put(h.root, 'src/a.ts', 'dirty\n');
    expect(await h.review(answer, '--base', 'fixture')).toMatchObject({ source: 'commits', base: fork, files: ['src/b.ts'], blocking: false });
    expect(h.requests[0]!.prompt).toContain('+topic');
    expect(h.requests[0]!.prompt).not.toContain('+dirty');
  });

  it('never sends protected files and names them instead', async () => {
    const h = await setup();
    await put(h.root, '.env', 'SYNTHETIC=old\n');
    await git(h.root, ['add', '-f', '.env']);
    await git(h.root, ['commit', '-m', 'env']);
    await put(h.root, '.env', 'SYNTHETIC=changed-value\n');
    await expect(h.review(answer)).rejects.toThrow('1 protected');
    await put(h.root, 'src/a.ts', 'two\n');
    expect(await h.review(answer)).toMatchObject({ files: ['src/a.ts'], excluded: ['.env'] });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]!.prompt).not.toContain('changed-value');
  });

  it('stores nothing when the reviewer edits a file, fails or answers for another id', async () => {
    const h = await setup();
    await put(h.root, 'src/a.ts', 'two\n');
    await expect(h.review(async request => { await put(h.root, 'src/a.ts', 'edited\n'); return answer(request); })).rejects.toThrow('changed during the review');
    await expect(h.review(() => ({ status: 'failed', errorCode: 'TIMEOUT' }))).rejects.toThrow('TIMEOUT');
    await expect(h.review(() => ({ output: { schemaVersion: 1, taskId: 'other', findings: [] } }))).rejects.toThrow('expected review-');
    expect(await h.reports()).toEqual([]);
  });

  it('refuses an empty diff, an unknown or option-like base, and bad arguments before any call', async () => {
    const h = await setup();
    await expect(h.review(answer)).rejects.toThrow('Nothing to review');
    await expect(h.review(answer, '--base', 'nope')).rejects.toThrow('Unknown base');
    await expect(h.review(answer, '--base', '--output=x')).rejects.toThrow('Invalid base');
    await expect(runCli(['review'], h.root)).rejects.toThrow('flow configure default');
    await expect(runCli(['review', '--provider', 'claude', '--base'], h.root)).rejects.toThrow('Usage: flow review');
    expect(h.requests).toHaveLength(0);
  });

  it('caps the diff and says so', async () => {
    const h = await setup();
    await put(h.root, 'src/a.ts', 'x'.repeat(5000));
    expect(await readReviewDiff(h.root, undefined, 1000)).toMatchObject({ truncated: true, files: ['src/a.ts'] });
  });
});
