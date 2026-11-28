import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { confinedPath, isMissing } from '../../core/policy/paths.js';

export async function readJson(file: string, maxBytes = 1048576): Promise<unknown> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new Error('JSON input must be a regular file');
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) throw new Error('JSON input exceeds size limit');
    return JSON.parse(buffer.subarray(0, offset).toString('utf8')) as unknown;
  } finally { await handle.close(); }
}

export class JsonStore {
  constructor(readonly root: string) {}

  async location(name: string): Promise<string> {
    return confinedPath(this.root, `.flow/${name}`);
  }
  async read(name: string): Promise<unknown> {
    return readJson(await this.location(name));
  }
  async initializeIgnore(): Promise<void> {
    const file = await this.location('.gitignore');
    let handle;
    try { handle = await open(file, 'wx', 0o600); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return;
      throw error;
    }
    try { await handle.writeFile('*\n'); await handle.sync(); }
    finally { await handle.close(); }
  }
  async exists(name: string): Promise<boolean> {
    try {
      const handle = await open(await this.location(name), 'r');
      await handle.close();
      return true;
    } catch (error) { if (isMissing(error)) return false; throw error; }
  }
  async write(name: string, value: unknown): Promise<void> {
    const file = await this.location(name);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await this.location(name);
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
        await handle.sync();
      } finally { await handle.close(); }
      await this.location(name);
      await rename(temporary, file);
      // Directory fsync is not portable to Windows; atomicity is distinct from power-loss durability.
      if (process.platform !== 'win32') {
        const directory = await open(path.dirname(file), 'r');
        try { await directory.sync(); } finally { await directory.close(); }
      }
    } finally {
      await unlink(temporary).catch(error => { if (!isMissing(error)) throw error; });
    }
  }
  async locked<T>(action: () => Promise<T>): Promise<T> {
    const lock = await this.location('state/mutation.lock');
    await mkdir(path.dirname(lock), { recursive: true, mode: 0o700 });
    await this.location('state/mutation.lock');
    let handle;
    try { handle = await open(lock, 'wx', 0o600); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        throw new Error('Flow mutation locked; inspect stale lock before manual recovery');
      }
      throw error;
    }
    try {
      await handle.writeFile(`${process.pid}\n`);
      await handle.sync();
      return await action();
    } finally { await handle.close(); await unlink(lock); }
  }
}
