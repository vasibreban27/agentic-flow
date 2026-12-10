import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planSchema } from '../src/core/contracts/schemas.js';
import type { JournalEvent, State } from '../src/core/contracts/schemas.js';
import { approve, draftState } from '../src/core/state/approval.js';
import { readJournal, saveState } from '../src/infrastructure/filesystem/journal.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { startRun } from '../src/core/workflow/transitions.js';
import { defaultConfig, samplePlan, tempRoot, testNow } from './helpers.js';

const plan = planSchema.parse(samplePlan());
const config = defaultConfig();
const draft = (): State => draftState(plan, config, testNow);
const approved = (): State => approve(draft(), plan, config, plan.baseCommit, testNow);
const running = (): State => startRun(approved(), plan, testNow);
const line = (event: JournalEvent): string => `${JSON.stringify(event)}\n`;
const journalPath = (root: string): string => path.join(root, '.flow/state/demo.jsonl');

describe('journal', { timeout: 30_000 }, () => {
  it('round trips: a missing journal is empty, saves append one event per seq', async () => {
    const root = await tempRoot();
    const store = new JsonStore(root);
    expect(await readJournal(store, 'demo')).toEqual([]);
    await saveState(store, 'demo', draft());
    await saveState(store, 'demo', approved());
    await saveState(store, 'demo', running());
    const events = await readJournal(store, 'demo');
    expect(events.map(item => [item.seq, item.event])).toEqual([[0, 'draft'], [1, 'approve'], [2, 'start-run']]);
    expect(await store.read('state/demo.json')).toMatchObject({ seq: 2, status: 'running' });
    expect((await readFile(journalPath(root), 'utf8')).endsWith('\n')).toBe(true);
  });
  it('does nothing for a repeated save and for a non-transition save', async () => {
    const root = await tempRoot();
    const store = new JsonStore(root);
    await saveState(store, 'demo', draft());
    await saveState(store, 'demo', draft());
    expect(await readJournal(store, 'demo')).toHaveLength(1);
    await saveState(store, 'demo', approved());
    await saveState(store, 'demo', { ...approved(), attestations: [{
      checkId: 'human-review', taskId: null, items: ['x'], planHash: 'c'.repeat(64), commit: plan.baseCommit, attestedAt: testNow,
    }] });
    expect(await readJournal(store, 'demo')).toHaveLength(2);
  });
  it('ignores a torn final line and removes it before the next append', async () => {
    const root = await tempRoot();
    const store = new JsonStore(root);
    await saveState(store, 'demo', draft());
    const complete = await readFile(journalPath(root), 'utf8');
    await writeFile(journalPath(root), `${complete}{"seq":1,"at":`);
    expect(await readJournal(store, 'demo')).toHaveLength(1);
    await saveState(store, 'demo', approved());
    expect(await readFile(journalPath(root), 'utf8')).toBe(complete + line(approved().lastEvent));
    expect(await readJournal(store, 'demo')).toHaveLength(2);
  });
  it('rejects a corrupt middle line, a gap and a duplicate seq', async () => {
    const root = await tempRoot();
    const store = new JsonStore(root);
    const first = draft().lastEvent;
    const second = approved().lastEvent;
    await mkdir(path.dirname(journalPath(root)), { recursive: true });
    await writeFile(journalPath(root), `${line(first)}not json\n${line(second)}`);
    await expect(readJournal(store, 'demo')).rejects.toThrow('corrupt');
    await writeFile(journalPath(root), `${line(first)}${JSON.stringify({ ...second, extra: 1 })}\n`);
    await expect(readJournal(store, 'demo')).rejects.toThrow('corrupt');
    await writeFile(journalPath(root), `${line(first)}${line({ ...second, seq: 2 })}`);
    await expect(readJournal(store, 'demo')).rejects.toThrow('sequence');
    await writeFile(journalPath(root), `${line(first)}${line({ ...second, seq: 0 })}`);
    await expect(readJournal(store, 'demo')).rejects.toThrow('sequence');
    await writeFile(journalPath(root), line(second));
    await expect(readJournal(store, 'demo')).rejects.toThrow('sequence');
  });
  it('refuses oversized lines and files', async () => {
    const root = await tempRoot();
    const store = new JsonStore(root);
    await mkdir(path.dirname(journalPath(root)), { recursive: true });
    await writeFile(journalPath(root), `${'x'.repeat(4097)}\n`);
    await expect(readJournal(store, 'demo')).rejects.toThrow('exceeds 4096');
    await writeFile(journalPath(root), ' '.repeat(4 * 1024 * 1024 + 1));
    await expect(readJournal(store, 'demo')).rejects.toThrow('size limit');
  });
  it('repairs a journal left one event behind by a crash on the next save', async () => {
    const root = await tempRoot();
    const store = new JsonStore(root);
    await saveState(store, 'demo', draft());
    // Crash: the state write for seq 1 landed, the journal append did not.
    await store.write('state/demo.json', approved());
    expect(await readJournal(store, 'demo')).toHaveLength(1);
    await saveState(store, 'demo', running());
    expect((await readJournal(store, 'demo')).map(item => item.event)).toEqual(['draft', 'approve', 'start-run']);
  });
  it('repairs by repeating the interrupted save', async () => {
    const root = await tempRoot();
    const store = new JsonStore(root);
    await saveState(store, 'demo', draft());
    await store.write('state/demo.json', approved());
    await saveState(store, 'demo', approved());
    expect((await readJournal(store, 'demo')).map(item => item.event)).toEqual(['draft', 'approve']);
  });
  it('throws when journal and state disagree', async () => {
    const root = await tempRoot();
    const store = new JsonStore(root);
    await saveState(store, 'demo', draft());
    await saveState(store, 'demo', approved());
    // Far behind: seq 2 state with only seq 0 in the journal and no stored state to repair from.
    const other = await tempRoot();
    const behind = new JsonStore(other);
    await saveState(behind, 'demo', draft());
    await expect(saveState(behind, 'demo', running())).rejects.toThrow('disagree');
    // Ahead: the journal already holds seq 1 but the state saved is the draft.
    await expect(saveState(store, 'demo', draft())).rejects.toThrow('disagree');
    // Same seq, different event.
    const forged = { ...approved(), lastEvent: { ...approved().lastEvent, at: '2027-01-01T00:00:00.000Z' } };
    await expect(saveState(store, 'demo', forged)).rejects.toThrow('disagree');
    expect(await readJournal(store, 'demo')).toHaveLength(2);
    await expect(saveState(store, 'other', draft())).rejects.toThrow('plan id');
    await expect(saveState(store, 'demo', { ...approved(), lastEvent: { ...approved().lastEvent, seq: 5 } })).rejects.toThrow('lastEvent');
  });
  it('refuses a journal path redirected through a symlink or junction', async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    const store = new JsonStore(root);
    await mkdir(path.join(root, '.flow/state'), { recursive: true });
    // A directory link is used because file symlinks need privileges on Windows; the confinement
    // check treats junctions and directory symlinks alike, so the result is identical on Linux.
    await symlink(outside, journalPath(root), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(readJournal(store, 'demo')).rejects.toThrow('Symlink');
    await expect(saveState(store, 'demo', draft())).rejects.toThrow('Symlink');
    const other = await tempRoot();
    await symlink(outside, path.join(other, '.flow'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(saveState(new JsonStore(other), 'demo', draft())).rejects.toThrow('Symlink');
  });
});
