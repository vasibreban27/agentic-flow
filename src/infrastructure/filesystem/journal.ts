import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { journalEventSchema, parseState, stateSchema } from '../../core/contracts/schemas.js';
import type { JournalEvent, State } from '../../core/contracts/schemas.js';
import { isMissing } from '../../core/policy/paths.js';
import type { JsonStore } from './json-store.js';

const maxLineBytes = 4096;
const maxFileBytes = 4 * 1024 * 1024;

interface Journal { events: JournalEvent[]; validBytes: number; totalBytes: number }

async function load(store: JsonStore, planId: string): Promise<Journal> {
  const file = await store.location(`state/${planId}.jsonl`);
  let handle;
  try { handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
  catch (error) { if (isMissing(error)) return { events: [], validBytes: 0, totalBytes: 0 }; throw error; }
  let content: Buffer;
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Journal must be a regular file');
    const buffer = Buffer.alloc(maxFileBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maxFileBytes) throw new Error('Journal exceeds size limit');
    content = buffer.subarray(0, offset);
  } finally { await handle.close(); }
  const events: JournalEvent[] = [];
  let start = 0;
  for (let end = content.indexOf(0x0a, start); end !== -1; end = content.indexOf(0x0a, start)) {
    const line = content.subarray(start, end);
    if (line.length > maxLineBytes) throw new Error(`Journal line ${events.length + 1} exceeds ${maxLineBytes} bytes`);
    let event: JournalEvent;
    try { event = journalEventSchema.parse(JSON.parse(line.toString('utf8'))); }
    catch { throw new Error(`Journal line ${events.length + 1} is corrupt`); }
    if (event.seq !== events.length) throw new Error(`Journal sequence broken at line ${events.length + 1}: found seq ${event.seq}`);
    events.push(event);
    start = end + 1;
  }
  // Bytes after the last newline are a torn append and are ignored.
  return { events, validBytes: start, totalBytes: content.length };
}

export async function readJournal(store: JsonStore, planId: string): Promise<JournalEvent[]> {
  return (await load(store, planId)).events;
}

async function append(store: JsonStore, planId: string, journal: Journal, event: JournalEvent): Promise<void> {
  const name = `state/${planId}.jsonl`;
  const file = await store.location(name);
  const line = `${JSON.stringify(event)}\n`;
  if (Buffer.byteLength(line) - 1 > maxLineBytes) throw new Error('Journal event exceeds line size limit');
  if (journal.totalBytes + Buffer.byteLength(line) > maxFileBytes) throw new Error('Journal would exceed size limit');
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await store.location(name);
  if (journal.validBytes < journal.totalBytes) {
    const repair = await open(file, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
    try { await repair.truncate(journal.validBytes); await repair.sync(); } finally { await repair.close(); }
  }
  const handle = await open(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  try { await handle.writeFile(line, 'utf8'); await handle.sync(); } finally { await handle.close(); }
}

// Writes the state atomically first, then lets the journal catch up. A crash between the
// two leaves the journal one event behind the stored state; the next call repairs it from
// the stored state's lastEvent before writing anything new.
export async function saveState(store: JsonStore, planId: string, input: State): Promise<void> {
  const state = stateSchema.parse(input);
  if (state.planId !== planId) throw new Error('State plan id does not match the journal');
  if (state.lastEvent.seq !== state.seq) throw new Error('State lastEvent does not match its seq');
  let journal = await load(store, planId);
  const name = `state/${planId}.json`;
  if (await store.exists(name)) {
    const stored = parseState(await store.read(name));
    if (journal.events.length === stored.seq) {
      await append(store, planId, journal, stored.lastEvent);
      journal = await load(store, planId);
    }
  }
  const last = journal.events.length - 1;
  if (state.seq !== last && state.seq !== last + 1) {
    throw new Error(`Journal and state disagree (journal at seq ${last}, state at seq ${state.seq})`);
  }
  if (state.seq === last && JSON.stringify(journal.events[last]) !== JSON.stringify(state.lastEvent)) {
    throw new Error('Journal and state disagree: the last journal event differs from the state lastEvent');
  }
  await store.write(name, state);
  if (state.seq === last + 1) await append(store, planId, journal, state.lastEvent);
}
