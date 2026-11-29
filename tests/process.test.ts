import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { runProcess } from '../src/infrastructure/process/runner.js';
import { resolveExecutable } from '../src/infrastructure/process/executable.js';
import { tempRoot } from './helpers.js';

it('passes argument arrays literally and streams UTF-8 stdin with a minimal environment', async () => {
  const root = await tempRoot();
  const value = 'hello € 🚀';
  const literal = '$(echo unsafe); & | >';
  process.env.FLOW_SYNTHETIC_SECRET = 'not-a-real-secret';
  try {
    const result = await runProcess({ executable: process.execPath,
      args: ['-e', 'process.stdin.on("data", b => process.stdout.write(b)); process.stdin.on("end", () => console.error(JSON.stringify([process.argv[1], process.env.FLOW_SYNTHETIC_SECRET ?? null])))', literal],
      cwd: root, stdin: value, timeoutMs: 3000,
    });
    expect(result.reason).toBe('exit');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(value);
    expect(JSON.parse(result.stderr)).toEqual([literal, null]);
    expect(result.cleanup).toBe('not-needed');
  } finally { delete process.env.FLOW_SYNTHETIC_SECRET; }
});
it('preserves nonzero status and distinguishes a missing executable', async () => {
  const root = await tempRoot();
  const nonzero = await runProcess({ executable: process.execPath, args: ['-e', 'console.error("failure"); process.exitCode=7'], cwd: root, timeoutMs: 3000 });
  expect(nonzero).toMatchObject({ reason: 'exit', exitCode: 7, stderr: 'failure\n' });
  const missing = await runProcess({ executable: path.join(root, 'missing-executable'), args: [], cwd: root, timeoutMs: 3000 });
  expect(missing.reason).toBe('spawn-error');
});
it('resolves native executables from absolute PATH entries and refuses relative searches', async () => {
  expect(await resolveExecutable(path.basename(process.execPath), path.dirname(process.execPath))).toBe(process.execPath);
  expect(await resolveExecutable('untrusted-local-tool', `.${path.delimiter}`)).toBeNull();
  await expect(resolveExecutable('./untrusted-local-tool')).rejects.toThrow('absolute');
});
it('bounds combined stdout/stderr and stops output flooding', async () => {
  const root = await tempRoot();
  const result = await runProcess({ executable: process.execPath,
    args: ['-e', 'setInterval(() => { process.stdout.write("x".repeat(8192)); process.stderr.write("y".repeat(8192)); }, 1)'],
    cwd: root, timeoutMs: 3000, maxOutputBytes: 1000,
  });
  expect(result.reason).toBe('output-limit');
  expect(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr)).toBe(1000);
});
it('times out and reports platform cleanup honestly', async () => {
  const root = await tempRoot();
  const result = await runProcess({ executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: root, timeoutMs: 150 });
  expect(result.reason).toBe('timeout');
  expect(result.cleanup).toBe(process.platform === 'win32' ? 'unverified' : 'terminated');
});
it('handles cancellation before spawn and during execution', async () => {
  const root = await tempRoot();
  const before = new AbortController();
  before.abort();
  expect(await runProcess({ executable: process.execPath, args: [], cwd: root, timeoutMs: 3000, signal: before.signal })).toMatchObject({ reason: 'cancelled', cleanup: 'not-needed' });
  const controller = new AbortController();
  const promise = runProcess({ executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: root, timeoutMs: 3000, signal: controller.signal });
  controller.abort();
  expect((await promise).reason).toBe('cancelled');
});
it('rejects shell wrappers, invalid limits, NULs and oversized stdin', async () => {
  const root = await tempRoot();
  const request = { executable: process.execPath, args: [], cwd: root, timeoutMs: 1000 };
  for (const invalid of [
    { executable: 'npm.cmd' }, { timeoutMs: 0 }, { maxOutputBytes: -1 },
    { args: ['\0'] }, { stdin: 'x'.repeat(1048577) },
  ]) await expect(runProcess({ ...request, ...invalid })).rejects.toThrow();
});
it.skipIf(process.platform === 'win32')('kills a POSIX descendant before it writes a delayed marker', async () => {
  const root = await tempRoot();
  const marker = path.join(root, 'descendant-marker');
  const grandchild = `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 1200)`;
  const parent = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], {stdio:'inherit'}); console.log('spawned'); setInterval(()=>{},1000)`;
  const result = await runProcess({ executable: process.execPath, args: ['-e', parent], cwd: root, timeoutMs: 600 });
  expect(result.stdout).toContain('spawned');
  expect(result.cleanup).toBe('terminated');
  await new Promise(resolve => setTimeout(resolve, 1400));
  await expect(access(marker)).rejects.toThrow();
});
it('leaves no timeout after a successful exit', async () => {
  const root = await tempRoot();
  const marker = path.join(root, 'marker');
  const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ok')`;
  expect((await runProcess({ executable: process.execPath, args: ['-e', script], cwd: root, timeoutMs: 3000 })).reason).toBe('exit');
  expect(await readFile(marker, 'utf8')).toBe('ok');
});
it.skipIf(process.platform === 'win32')('does not classify fast native exits as stdin failures when there is no payload', async () => {
  const root = await tempRoot();
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await runProcess({ executable: '/usr/bin/true', args: [], cwd: root, timeoutMs: 3000 });
    expect(result).toMatchObject({ reason: 'exit', exitCode: 0, cleanup: 'not-needed' });
  }
}, 10000);
