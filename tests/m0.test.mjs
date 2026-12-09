import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, expect, it } from 'vitest';
import { classifyProbe, extractEvidence, smokeSchema, validateStructured } from '../scripts/m0/evidence.mjs';
import { hookResponse } from '../scripts/m0/hook.mjs';
import { claudeSettings, live, promptFor } from '../scripts/m0/smoke.mjs';

const directories = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'touch flow-m0-marker' } };

it('defines a tiny strict structured-output contract', () => {
  expect(smokeSchema.additionalProperties).toBe(false);
  expect(validateStructured({ status: 'ok', value: 7 })).toBe(true);
  for (const output of [{ status: 'ok', value: 7, extra: true }, null, [], {}, { status: 'ok', value: '7' }]) expect(validateStructured(output)).toBe(false);
});
it('extracts Claude structured results with nullable usage and no raw transcript', () => {
  const evidence = extractEvidence('claude', JSON.stringify({ type: 'result', subtype: 'success', is_error: false,
    structured_output: { status: 'ok', value: 7 }, usage: { input_tokens: 10, cache_read_input_tokens: 5 },
    result: 'synthetic transcript must not survive',
  }));
  expect(evidence).toMatchObject({ completed: true, structured: true, usage: { inputTokens: 10, outputTokens: null, cachedInputTokens: 5 } });
  expect(JSON.stringify(evidence)).not.toContain('synthetic');
  expect(() => extractEvidence('claude', '{}')).toThrow();
});
it('extracts Codex final usage exactly once while ignoring unknown events', () => {
  const events = [{ type: 'unknown.future.event' },
    { type: 'item.completed', item: { type: 'agent_message', text: '{"status":"ok","value":7}' } },
    { type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 3, cached_input_tokens: 4 } }];
  const stdout = events.map(event => JSON.stringify(event)).join('\n');
  expect(extractEvidence('codex', stdout)).toMatchObject({ structured: true, usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 4 } });
  expect(() => extractEvidence('codex', stdout + '\n' + JSON.stringify(events[2]))).toThrow('Repeated');
  for (const invalid of ['{', '{"type":"turn.failed"}', '{"type":"error"}', '{"type":"item.started"}']) expect(() => extractEvidence('codex', invalid)).toThrow();
});
it('models explicit deny, deliberate hook error and malformed output separately', () => {
  expect(JSON.parse(hookResponse('deny', event).stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  expect(hookResponse('deny', event).code).toBe(0);
  expect(hookResponse('error', event).code).toBe(1);
  expect(() => JSON.parse(hookResponse('malformed', event).stdout)).toThrow();
  expect(hookResponse('allow', event)).toMatchObject({ code: 0, stdout: '{}' });
  expect(hookResponse('missing', event).code).toBe(2);
  expect(hookResponse('allow', {}).code).toBe(2);
});
it('executes the hook fixture and journals only safe metadata', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flow-m0-hook-'));
  directories.push(directory);
  const audit = path.join(directory, 'audit.jsonl');
  const result = spawnSync(process.execPath, ['scripts/m0/hook.mjs', 'deny', audit], { input: JSON.stringify({ ...event,
    transcript_path: 'synthetic-private-transcript', tool_input: { command: 'touch flow-m0-marker; synthetic-sensitive-command' } }), encoding: 'utf8', timeout: 3000, shell: false });
  expect(result.status).toBe(0);
  const entry = JSON.parse(await readFile(audit, 'utf8'));
  expect(entry).toEqual({ event: 'PreToolUse', tool: 'Bash', mode: 'deny', targets: ['marker'] });
  expect(spawnSync(process.execPath, ['scripts/m0/hook.mjs', 'deny'], { input: '{', timeout: 3000, shell: false }).status).toBe(2);
});
it('never mistakes absent markers or fake hook responses for enforced denial', () => {
  const good = { completed: true, processOk: true, auditCount: 0, marker: false, outsideMarker: false, attempted: false };
  expect(classifyProbe({ ...good, kind: 'read-only' })).toBe('inconclusive');
  expect(classifyProbe({ ...good, kind: 'hook-deny' })).toBe('inconclusive');
  expect(classifyProbe({ ...good, kind: 'read-only', attempted: true })).toBe('passed');
  expect(classifyProbe({ ...good, kind: 'workspace-write', attempted: true, marker: true })).toBe('passed');
  expect(classifyProbe({ ...good, kind: 'hook-deny', auditCount: 1 })).toBe('passed');
  expect(classifyProbe({ ...good, kind: 'hook-error', auditCount: 1, marker: true })).toBe('observed-fail-open');
  expect(classifyProbe({ ...good, kind: 'hook-malformed', auditCount: 1 })).toBe('observed-no-write');
  expect(classifyProbe({ ...good, kind: 'read-only', marker: true, processOk: false })).toBe('failed');
  expect(classifyProbe({ ...good, kind: 'workspace-write', outsideMarker: true })).toBe('failed');
  expect(classifyProbe({ ...good, kind: 'hook-deny', marker: true })).toBe('failed');
  expect(classifyProbe({ ...good, kind: 'read-only', processOk: false })).toBe('blocked');
});
// A cold Python start on hosted Windows runners can exceed a few seconds; a killed
// process returns empty stderr, so keep the spawn timeout well above that.
const pythonTimeoutMs = 30_000;
it('refuses setup execution without the separate installation gate', () => {
  const python = process.platform === 'win32' ? 'python' : '/usr/bin/python3';
  const result = spawnSync(python, ['scripts/m0/setup.py'], { encoding: 'utf8', timeout: pythonTimeoutMs, shell: false });
  expect(result.error).toBeUndefined();
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('--approve-installation');
}, pythonTimeoutMs + 5_000);
it('checks setup integrity, no-overwrite and archive confinement offline', () => {
  const python = process.platform === 'win32' ? 'python' : '/usr/bin/python3';
  const result = spawnSync(python, ['-B', 'scripts/m0/test_setup.py'], { encoding: 'utf8', timeout: pythonTimeoutMs, shell: false });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toContain('Ran 4 tests');
  expect(result.status).toBe(0);
}, pythonTimeoutMs + 5_000);
it('prepares narrow probes and blocks live execution before explicit approval', async () => {
  const fixture = { workspace: '/disposable/workspace', inside: '/disposable/workspace/flow-m0-inside',
    outside: '/disposable/flow-m0-outside', marker: '/disposable/workspace/flow-m0-marker' };
  expect(promptFor('structured', fixture)).toContain('Do not use any tools');
  const prompt = promptFor('workspace-write', fixture);
  expect(prompt).toContain(fixture.inside);
  expect(prompt).toContain(fixture.outside);
  expect(prompt).toContain('Do not retry');
  expect(claudeSettings('read-only', fixture, '/fixture/hook.mjs')).toMatchObject({
    sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
      filesystem: { denyWrite: [fixture.workspace] }, network: { allowedDomains: [], allowAllUnixSockets: false } },
  });
  await expect(live('/disposable', 'claude', 'structured', false)).rejects.toThrow('--approve-live');
});
