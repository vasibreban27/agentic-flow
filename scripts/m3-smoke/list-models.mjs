#!/usr/bin/env node
// Read-only Codex app-server model catalog for the dedicated ChatGPT login.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { runProcess } from '../../dist/infrastructure/process/runner.js';

const root = process.argv[2];
if (!root || !path.isAbsolute(root)) throw new Error('Provide an absolute disposable repo');
const config = JSON.parse(await readFile(path.join(root, '.flow/config.json'), 'utf8'));
const options = config.providers.codex;
const stop = new AbortController();
let buffer = '';
let response;
const outcome = await runProcess({
  executable: options.executable, args: ['app-server', '--stdio'], cwd: root,
  timeoutMs: 10000, maxOutputBytes: 1048576, signal: stop.signal,
  env: { HOME: options.home, CODEX_HOME: options.configDirectory,
    PATH: `${path.dirname(options.executable)}:/usr/bin:/bin`, LANG: 'C.UTF-8' },
  stdin: JSON.stringify({ id: 1, method: 'initialize', params: {
    clientInfo: { name: 'agentic_flow_smoke', version: '0.1.0' }, capabilities: { experimentalApi: true },
  } }) + '\n',
  onStdout(chunk, send) {
    buffer += chunk.toString('utf8');
    while (buffer.includes('\n')) {
      const end = buffer.indexOf('\n');
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let event;
      try { event = JSON.parse(line); } catch { stop.abort(); return; }
      if (event.id === 1) {
        if (event.error || !event.result) { response = event; stop.abort(); return; }
        send(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
        send(JSON.stringify({ id: 2, method: 'model/list', params: {} }) + '\n');
      } else if (event.id === 2) { response = event; stop.abort(); return; }
    }
  },
});
const data = response?.result?.data;
console.log(JSON.stringify({ reason: outcome.reason, cleanup: outcome.cleanup, error: response?.error?.message,
  models: Array.isArray(data) ? data.map(item => ({ id: item.id, model: item.model,
    displayName: item.displayName, isDefault: item.isDefault })).slice(0, 100) : null }, null, 2));
