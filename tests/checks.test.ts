import { access, mkdir, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Check } from '../src/core/contracts/schemas.js';
import { runCheck } from '../src/infrastructure/checks/run-check.js';
import { tempRoot } from './helpers.js';

const commit = 'a'.repeat(40);
const now = () => '2026-01-01T00:00:00.000Z';

function exitCheck(script: string, timeoutSeconds = 20): Check {
  return { executable: process.execPath, args: ['-e', script], cwd: '.', timeoutSeconds, evidence: { type: 'exit-code' } };
}
function metricCheck(script: string, over: { comparison?: '>=' | '<=' | '=='; threshold?: number; pointer?: string; file?: string } = {}): Check {
  return {
    executable: process.execPath, args: ['-e', script], cwd: '.', timeoutSeconds: 20,
    evidence: {
      type: 'metric', file: over.file ?? 'metric.json', pointer: over.pointer ?? '/score',
      comparison: over.comparison ?? '>=', threshold: over.threshold ?? 5,
    },
  };
}
const write = (content: string) => `require('fs').writeFileSync('metric.json', ${JSON.stringify(content)})`;
async function run(root: string, check: Check, id = 'c1') {
  return runCheck({ root, checkId: id, check, taskId: 'T1', commit, now });
}

describe('runCheck', { timeout: 60_000 }, () => {
  it('passes on exit 0 and fails on non-zero with the exit code', async () => {
    const root = await tempRoot();
    const pass = await run(root, exitCheck('process.stdout.write("hello")'));
    expect(pass.record).toEqual({
      checkId: 'c1', taskId: 'T1', type: 'exit-code', outcome: 'pass', exitCode: 0,
      metricValue: null, commit, recordedAt: now(),
    });
    expect(pass.stdoutTail).toBe('hello');
    const fail = await run(root, exitCheck('process.stderr.write("bad");process.exit(3)'));
    expect(fail.record).toMatchObject({ outcome: 'fail', exitCode: 3 });
    expect(fail.stderrTail).toBe('bad');
  });
  it('keeps only the last 4096 characters of output', async () => {
    const root = await tempRoot();
    const result = await run(root, exitCheck('process.stdout.write("x".repeat(10000)+"END")'));
    expect(result.stdoutTail).toHaveLength(4096);
    expect(result.stdoutTail.endsWith('END')).toBe(true);
  });
  it('turns timeouts, missing executables and output floods into error', async () => {
    const root = await tempRoot();
    const timeout = await run(root, exitCheck('setTimeout(()=>{},30000)', 1));
    expect(timeout.record).toMatchObject({ outcome: 'error', exitCode: null });
    const missing = await run(root, { ...exitCheck(''), executable: 'definitely-not-an-executable-xyz' });
    expect(missing.record).toMatchObject({ outcome: 'error', exitCode: null });
    const flood = await run(root, exitCheck('process.stdout.write("y".repeat(3*1024*1024))'));
    expect(flood.record).toMatchObject({ outcome: 'error', exitCode: null });
  });
  it('evaluates a refreshed metric file', async () => {
    const root = await tempRoot();
    const pass = await run(root, metricCheck(write('{"score": 7}')));
    expect(pass.record).toMatchObject({ type: 'metric', outcome: 'pass', exitCode: 0, metricValue: 7 });
    const fail = await run(root, metricCheck(write('{"score": 7}'), { comparison: '<=', threshold: 5 }));
    expect(fail.record).toMatchObject({ outcome: 'fail', metricValue: 7 });
  });
  it('fails a metric check with non-zero exit and errors on bad metric files', async () => {
    const root = await tempRoot();
    const nonZero = await run(root, metricCheck(`${write('{"score": 9}')};process.exit(1)`));
    expect(nonZero.record).toMatchObject({ outcome: 'fail', exitCode: 1, metricValue: null });
    const missing = await run(root, metricCheck('0', { file: 'absent.json' }));
    expect(missing.record).toMatchObject({ outcome: 'error', exitCode: 0, metricValue: null });
    const oversized = await run(root, metricCheck(`require('fs').writeFileSync('metric.json', '{"score": 7, "pad": "' + 'x'.repeat(70000) + '"}')`));
    expect(oversized.record).toMatchObject({ outcome: 'error', metricValue: null });
    const invalid = await run(root, metricCheck(write('not json')));
    expect(invalid.record).toMatchObject({ outcome: 'error', metricValue: null });
    const string = await run(root, metricCheck(write('{"score": "7"}')));
    expect(string.record).toMatchObject({ outcome: 'error', metricValue: null });
    const absent = await run(root, metricCheck(write('{"other": 7}')));
    expect(absent.record).toMatchObject({ outcome: 'error', metricValue: null });
  });
  it('rejects a stale metric file that the check did not rewrite', async () => {
    const root = await tempRoot();
    await writeFile(path.join(root, 'metric.json'), '{"score": 99}');
    const stale = await run(root, metricCheck('0'));
    expect(stale.record).toMatchObject({ outcome: 'error', exitCode: 0, metricValue: null });
    const refreshed = await run(root, metricCheck(write('{"score": 100}')));
    expect(refreshed.record).toMatchObject({ outcome: 'pass', metricValue: 100 });
  });
  it('throws for a pre-existing symlinked metric file without running the process', async () => {
    const root = await tempRoot();
    await writeFile(path.join(root, 'target.json'), '{"score": 99}');
    try { await symlink('target.json', path.join(root, 'metric.json'), 'file'); }
    catch { return; } // File symlinks need privileges on some Windows hosts; the junction test covers confinement.
    // Path policy rejects every symlink, so this is a policy error (throw), like the junction case.
    await expect(run(root, metricCheck(`require('fs').writeFileSync('ran.txt','x')`))).rejects.toThrow('Symlink');
    await expect(access(path.join(root, 'ran.txt'))).rejects.toThrow();
  });
  it('errors when the check itself replaces the metric file with a symlink', async () => {
    const root = await tempRoot();
    await writeFile(path.join(root, 'target.json'), '{"score": 99}');
    try {
      await symlink('target.json', path.join(root, 'probe.json'), 'file');
      await unlink(path.join(root, 'probe.json'));
    } catch { return; } // Same privilege limit as above.
    const result = await run(root, metricCheck(`require('fs').symlinkSync('target.json', 'metric.json', 'file')`));
    expect(result.record).toMatchObject({ outcome: 'error', exitCode: 0, metricValue: null });
  });
  it('throws for a metric file inside a directory junction or symlink', async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await symlink(outside, path.join(root, 'out'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(run(root, metricCheck('0', { file: 'out/metric.json' }))).rejects.toThrow();
  });
  it('throws for manual checks and escaping working directories', async () => {
    const root = await tempRoot();
    const manual: Check = { evidence: { type: 'manual', checklist: ['Looked'] } };
    await expect(run(root, manual)).rejects.toThrow('manual');
    await expect(run(root, { ...exitCheck('0'), cwd: '../elsewhere' })).rejects.toThrow();
    await mkdir(path.join(root, 'sub'));
    await expect(run(root, { ...exitCheck('0'), cwd: 'sub' })).resolves.toMatchObject({ record: { outcome: 'pass' } });
  });
});
