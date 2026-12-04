import { spawn } from 'node:child_process';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { resolveExecutable } from './executable.js';

export interface ProcessRequest {
  executable: string;
  args: readonly string[];
  cwd: string;
  stdin?: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  env?: Readonly<Record<string, string>>;
  // Bounded local protocols (e.g. readiness RPC); not used for model prompts.
  onStdout?: (chunk: Buffer, send: (text: string) => void) => void;
}
export interface ProcessResult {
  reason: 'exit' | 'spawn-error' | 'timeout' | 'cancelled' | 'output-limit' | 'io-error';
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  cleanup: 'not-needed' | 'terminated' | 'unverified';
}
export function minimalEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL'].includes(key.toUpperCase())) env[key] = value;
  }
  return env;
}
export async function runProcess(request: ProcessRequest): Promise<ProcessResult> {
  if (!request.executable || /\.(cmd|bat|ps1)$/i.test(request.executable)
    || request.executable.includes('\0') || request.args.some(arg => arg.includes('\0'))
    || !Number.isFinite(request.timeoutMs) || request.timeoutMs < 1) throw new Error('Invalid process request');
  const limit = request.maxOutputBytes ?? 1048576;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 16777216) throw new Error('Invalid output limit');
  if (Buffer.byteLength(request.stdin ?? '') > 1048576) throw new Error('Process stdin exceeds size limit');
  const env = minimalEnvironment();
  for (const [key, value] of Object.entries(request.env ?? {})) {
    // This map is trusted composition input, never agent output or inherited wholesale.
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key) || /^(NODE_OPTIONS|LD_.*|DYLD_.*|BASH_ENV|ENV|PYTHONPATH)$/.test(key)
      || value.includes('\0')) throw new Error('Unsupported process environment override');
    for (const inherited of Object.keys(env)) if (inherited.toUpperCase() === key) delete env[inherited];
    env[key] = value;
  }
  const started = performance.now();
  if (request.signal?.aborted) return {
    reason: 'cancelled', exitCode: null, stdout: '', stderr: '', durationMs: 0, cleanup: 'not-needed',
  };
  const executable = await resolveExecutable(request.executable, env.PATH);
  if (!executable) return {
    reason: 'spawn-error', exitCode: null, stdout: '', stderr: '',
    durationMs: performance.now() - started, cleanup: 'not-needed',
  };
  if (request.signal?.aborted) return {
    reason: 'cancelled', exitCode: null, stdout: '', stderr: '',
    durationMs: performance.now() - started, cleanup: 'not-needed',
  };
  return new Promise<ProcessResult>((resolve, reject) => {
    const child = spawn(executable, [...request.args], {
      cwd: request.cwd, env, shell: false,
      detached: process.platform !== 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let captured = 0;
    let inputBytes = Buffer.byteLength(request.stdin ?? '');
    let reason: ProcessResult['reason'] = 'exit';
    let cleanup: ProcessResult['cleanup'] = 'not-needed';
    let termination: Promise<void> = Promise.resolve();
    let finished = false;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    function finish(code: number | null): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      request.signal?.removeEventListener('abort', abort);
      void termination.then(() => resolve({
        reason, exitCode: code, stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        durationMs: performance.now() - started, cleanup,
      }), reject);
    }
    function stop(next: ProcessResult['reason']): void {
      if (reason !== 'exit' || finished) return;
      reason = next;
      cleanup = 'unverified';
      const pid = child.pid;
      if (pid !== undefined) {
        if (process.platform === 'win32') {
          termination = new Promise<void>(done => {
            const killer = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
              ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore', env: minimalEnvironment() });
            const killTimer = setTimeout(() => { killer.kill(); child.kill(); done(); }, 1500);
            killer.once('error', () => { clearTimeout(killTimer); child.kill(); done(); });
            killer.once('close', () => { clearTimeout(killTimer); child.kill(); done(); });
            // Windows tree termination is best effort until independently verified.
          });
        } else {
          try { process.kill(-pid, 'SIGKILL'); cleanup = 'terminated'; }
          catch { child.kill('SIGKILL'); }
        }
      }
      child.stdin.destroy();
      forceTimer = setTimeout(() => {
        cleanup = 'unverified'; child.stdout.destroy(); child.stderr.destroy(); finish(null);
      }, 2500);
    }
    function capture(chunk: Buffer, target: Buffer[]): void {
      const remaining = limit - captured;
      target.push(chunk.subarray(0, Math.max(0, remaining)));
      captured += Math.min(remaining, chunk.length);
      if (chunk.length > remaining) stop('output-limit');
    }
    const abort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timeout'), request.timeoutMs);
    request.signal?.addEventListener('abort', abort, { once: true });
    if (request.signal?.aborted) abort();
    child.stdout.on('data', (chunk: Buffer) => {
      capture(chunk, stdout);
      if (reason !== 'exit') return;
      try {
        request.onStdout?.(chunk, text => {
          inputBytes += Buffer.byteLength(text);
          if (inputBytes > 1048576) throw new Error('Protocol input exceeds size limit');
          if (reason === 'exit' && !finished) child.stdin.write(text);
        });
      } catch { stop('io-error'); }
    });
    child.stderr.on('data', (chunk: Buffer) => capture(chunk, stderr));
    child.once('error', () => { reason = 'spawn-error'; finish(null); });
    child.once('close', code => finish(code));
    const hasInput = (request.stdin?.length ?? 0) > 0;
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      // A fast command can close its pipe before EOF is delivered. With no
      // payload there is no lost input, so EPIPE must not turn exit 0 into failure.
      if (hasInput || error.code !== 'EPIPE') stop('io-error');
    });
    child.stdout.on('error', () => stop('io-error'));
    child.stderr.on('error', () => stop('io-error'));
    if (request.onStdout) {
      if (hasInput) child.stdin.write(request.stdin);
    } else if (hasInput) child.stdin.end(request.stdin);
    else child.stdin.end();
  });
}
