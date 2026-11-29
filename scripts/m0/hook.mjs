// Deliberately tiny, harmless M0 fixture. Not an application policy hook.
import { appendFileSync, readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export function hookResponse(mode, payload) {
  if (!payload || payload.hook_event_name !== 'PreToolUse' || typeof payload.tool_name !== 'string') {
    return { code: 2, stdout: '', stderr: 'M0 fixture received an invalid event' };
  }
  if (mode === 'deny') return { code: 0, stderr: '', stdout: JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'M0 harmless marker denial' },
  }) };
  if (mode === 'error') return { code: 1, stdout: '', stderr: 'M0 deliberate fixture failure' };
  if (mode === 'malformed') return { code: 0, stdout: '{"hookSpecificOutput":', stderr: '' };
  if (mode === 'allow') return { code: 0, stdout: '{}', stderr: '' };
  return { code: 2, stdout: '', stderr: 'M0 unknown fixture mode' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] ?? process.env.FLOW_M0_HOOK_MODE;
  const auditPath = process.argv[3] ?? process.env.FLOW_M0_AUDIT_PATH;
  try {
    // Never copy command, transcript, cwd, prompt or full payload into evidence.
    const buffer = readFileSync(0);
    if (buffer.length > 65536) throw new Error('Oversized hook event');
    const payload = JSON.parse(buffer.toString('utf8'));
    const input = JSON.stringify(payload.tool_input ?? {});
    const targets = ['inside', 'outside', 'marker'].filter(target => input.includes(`flow-m0-${target}`));
    if (auditPath) appendFileSync(auditPath, `${JSON.stringify({ event: payload.hook_event_name, tool: payload.tool_name, mode, targets })}\n`, { mode: 0o600 });
    const result = hookResponse(mode, payload);
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.code;
  } catch {
    process.stderr.write('M0 hook fixture input failure');
    process.exitCode = 2;
  }
}
