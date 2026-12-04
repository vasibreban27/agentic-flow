import { StringDecoder } from 'node:string_decoder';
import type { ProcessRequest } from '../../infrastructure/process/runner.js';
import { record, requireReadyProcess } from '../shared.js';
import type { ProcessRunner } from '../shared.js';

// Read native effective metadata, never config/read, auth files or hook commands.
// The reviewed hash is supplied by the caller; this code never grants trust.
export async function inspectHooks(runner: ProcessRunner, context: Omit<ProcessRequest, 'args'>,
  reviewedHashes: readonly string[]): Promise<{ ready: boolean; nativeHooks: boolean }> {
  const features = await runner({ ...context, args: ['features', 'list'] });
  requireReadyProcess(features);
  if (features.reason !== 'exit' || features.exitCode !== 0 || features.cleanup === 'unverified') return { ready: false, nativeHooks: false };
  const enabled = /^hooks\s+\S+\s+true\s*$/m.test(features.stdout);
  const stop = new AbortController();
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let initialized = false;
  let response: unknown;
  const signal = context.signal ? AbortSignal.any([context.signal, stop.signal]) : stop.signal;
  const result = await runner({ ...context, signal, args: ['app-server', '--stdio'],
    stdin: JSON.stringify({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'agentic_flow', version: '0.1.0' }, capabilities: { experimentalApi: true },
    } }) + '\n',
    onStdout(chunk, send) {
      buffer += decoder.write(chunk);
      while (buffer.includes('\n')) {
        const index = buffer.indexOf('\n');
        const event = record(JSON.parse(buffer.slice(0, index)));
        buffer = buffer.slice(index + 1);
        if (event.error && (event.id === 1 || event.id === 2)) { stop.abort(); return; }
        if (event.id === 1 && !initialized) {
          if (!Object.hasOwn(event, 'result')) { stop.abort(); return; }
          initialized = true;
          send(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
          send(JSON.stringify({ id: 2, method: 'hooks/list', params: { cwds: [context.cwd] } }) + '\n');
        } else if (event.id === 2 && initialized) { response = event.result; stop.abort(); return; }
      }
    },
  });
  // Finishing the bounded RPC intentionally terminates the local server group.
  if (result.cleanup === 'unverified' || context.signal?.aborted || !response || !stop.signal.aborted
    || (result.reason !== 'cancelled' && !(result.reason === 'exit' && result.exitCode === 0))) return { ready: false, nativeHooks: false };
  const data = record(response).data;
  if (!Array.isArray(data) || data.length !== 1) return { ready: false, nativeHooks: false };
  const entry = record(data[0]);
  if (entry.cwd !== context.cwd || !Array.isArray(entry.warnings) || entry.warnings.length !== 0
    || !Array.isArray(entry.errors) || entry.errors.length !== 0 || !Array.isArray(entry.hooks)) return { ready: false, nativeHooks: false };
  const hooks = entry.hooks.map(record).filter(hook => hook.enabled !== false);
  const ready = reviewedHashes.every(hash => hooks.some(hook => hook.currentHash === hash))
    && hooks.every(hook => enabled && hook.enabled === true && hook.trustStatus === 'trusted'
      && typeof hook.currentHash === 'string' && reviewedHashes.includes(hook.currentHash));
  return { ready, nativeHooks: ready && hooks.length > 0 };
}
