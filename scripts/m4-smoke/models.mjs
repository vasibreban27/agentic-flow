#!/usr/bin/env node
// Read-only native catalog; no model turn or auth-file access.
import os from 'node:os';
import path from 'node:path';
import { runProcess } from '../../dist/infrastructure/process/runner.js';

const root = path.resolve(process.argv[2] ?? '');
const base = path.join(os.homedir(), '.local/share/agentic-flow/m4-smoke/runs');
if (path.dirname(root) !== base || !path.basename(root).startsWith('m4-')) throw new Error('Provide a prepared M4 run');
const m0 = path.join(os.homedir(), '.local/share/agentic-flow/m0');
const bin = path.join(m0, 'toolchain-22.23.5-2.1.332-0.172.0/bin');
const stop = new AbortController();
let buffer = '';
let response;
const result = await runProcess({ executable: path.join(bin, 'codex'), args: ['app-server', '--stdio'],
  cwd: path.join(root, 'codex-deny'), timeoutMs: 20_000, maxOutputBytes: 1048576, signal: stop.signal,
  env: { HOME: os.homedir(), CODEX_HOME: path.join(m0, 'auth/codex'), PATH: `${bin}:/usr/bin:/bin`, LANG: 'C.UTF-8' },
  stdin: JSON.stringify({ id: 1, method: 'initialize', params: {
    clientInfo: { name: 'agentic_flow_m4', version: '0.1.0' }, capabilities: { experimentalApi: true },
  } }) + '\n',
  onStdout(chunk, send) {
    buffer += chunk.toString('utf8');
    while (buffer.includes('\n')) {
      const end = buffer.indexOf('\n');
      const event = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (event.id === 1) {
        if (event.error || !event.result) { response = event; stop.abort(); return; }
        send(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
        send(JSON.stringify({ id: 2, method: 'model/list', params: {} }) + '\n');
      } else if (event.id === 2) { response = event; stop.abort(); return; }
    }
  },
});
const data = response?.result?.data;
console.log(JSON.stringify({ reason: result.reason, cleanup: result.cleanup,
  models: Array.isArray(data) ? data.map(item => ({ id: item.id, model: item.model, isDefault: item.isDefault })) : null,
}, null, 2));
