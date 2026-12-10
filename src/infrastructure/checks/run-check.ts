import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { confinedPath, isMissing } from '../../core/policy/paths.js';
import { evidenceRecordSchema } from '../../core/contracts/schemas.js';
import type { Check } from '../../core/contracts/schemas.js';
import { compareMetric, resolvePointer } from '../../core/state/evidence.js';
import { readJson } from '../filesystem/json-store.js';
import { runProcess } from '../process/runner.js';

const metricFileLimit = 65536;
const tailLength = 4096;

type EvidenceRecord = ReturnType<typeof evidenceRecordSchema.parse>;

export interface CheckRun {
  root: string;
  checkId: string;
  check: Check;
  taskId: string | null;
  commit: string;
  now: () => string;
  signal?: AbortSignal;
  runner?: typeof runProcess;
}
export interface CheckResult { record: EvidenceRecord; stdoutTail: string; stderrTail: string }

interface Snapshot { mtimeMs: number; size: number; sha256: string | null }

async function digest(file: string, size: number): Promise<string | null> {
  // Oversized files are rejected later; do not read them just to hash.
  if (size > metricFileLimit) return null;
  return createHash('sha256').update(await readFile(file)).digest('hex');
}
// Returns null when missing, undefined when the entry is not a plain regular file.
async function snapshot(file: string): Promise<Snapshot | null | undefined> {
  let stat;
  try { stat = await lstat(file); } catch (error) { if (isMissing(error)) return null; throw error; }
  if (stat.isSymbolicLink() || !stat.isFile()) return undefined;
  return { mtimeMs: stat.mtimeMs, size: stat.size, sha256: await digest(file, stat.size) };
}
function tail(text: string): string {
  return text.length > tailLength ? text.slice(-tailLength) : text;
}

export async function runCheck(run: CheckRun): Promise<CheckResult> {
  const { check } = run;
  if (!('executable' in check)) throw new Error(`Check ${run.checkId} is manual and cannot be run`);
  const cwd = await confinedPath(run.root, check.cwd, true);
  const metric = check.evidence.type === 'metric' ? check.evidence : undefined;
  const metricFile = metric ? await confinedPath(run.root, metric.file) : undefined;
  let before: Snapshot | null | undefined = null;
  if (metricFile) before = await snapshot(metricFile);

  let outcome: 'pass' | 'fail' | 'error' = 'error';
  let exitCode: number | null = null;
  let metricValue: number | null = null;
  let stdoutTail = '';
  let stderrTail = '';

  if (before !== undefined) {
    // A process that cannot be started or supervised is evidence of an error, not an exception.
    const result = await (run.runner ?? runProcess)({
      executable: check.executable, args: check.args, cwd, timeoutMs: check.timeoutSeconds * 1000,
      maxOutputBytes: 1048576, ...(run.signal ? { signal: run.signal } : {}),
    }).catch((): Awaited<ReturnType<typeof runProcess>> => ({
      reason: 'spawn-error', exitCode: null, stdout: '', stderr: '', durationMs: 0, cleanup: 'not-needed',
    }));
    stdoutTail = tail(result.stdout);
    stderrTail = tail(result.stderr);
    if (result.reason === 'exit') {
      exitCode = result.exitCode;
      if (exitCode !== 0) outcome = 'fail';
      else if (!metric) outcome = 'pass';
      else {
        try {
          const checked = await confinedPath(run.root, metric.file);
          const after = await snapshot(checked);
          const refreshed = after && (before === null || after.mtimeMs !== before.mtimeMs
            || after.size !== before.size || after.sha256 !== before.sha256);
          if (refreshed) {
            const value = resolvePointer(await readJson(checked, metricFileLimit), metric.pointer);
            if (typeof value === 'number' && Number.isFinite(value)) {
              metricValue = value;
              outcome = compareMetric(value, metric.comparison, metric.threshold) ? 'pass' : 'fail';
            }
          }
        } catch { outcome = 'error'; metricValue = null; }
      }
    }
  }
  const record = evidenceRecordSchema.parse({
    checkId: run.checkId, taskId: run.taskId, type: check.evidence.type, outcome, exitCode,
    metricValue, commit: run.commit, recordedAt: run.now(),
  });
  return { record, stdoutTail, stderrTail };
}
