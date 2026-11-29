// M0-only evidence extraction. Raw provider output is never written to a report.
export const smokeSchema = {
  type: 'object', additionalProperties: false,
  properties: { status: { type: 'string', enum: ['ok'] }, value: { type: 'integer', enum: [7] } },
  required: ['status', 'value'],
};
export const unknownUsage = () => ({ inputTokens: null, outputTokens: null, cachedInputTokens: null });
export function validateStructured(output) {
  return output !== null && typeof output === 'object' && !Array.isArray(output)
    && Object.keys(output).sort().join(',') === 'status,value' && output.status === 'ok' && output.value === 7;
}
function count(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }
export function extractEvidence(provider, stdout) {
  if (typeof stdout !== 'string') throw new Error('Expected captured text');
  if (provider === 'claude') {
    const result = JSON.parse(stdout);
    if (result.type !== 'result') throw new Error('Missing Claude result envelope');
    return {
      completed: result.is_error === false && result.subtype === 'success',
      structured: validateStructured(result.structured_output),
      usage: { inputTokens: count(result.usage?.input_tokens), outputTokens: count(result.usage?.output_tokens),
        cachedInputTokens: count(result.usage?.cache_read_input_tokens) },
      // Cost is deliberately omitted: subscription usage is not API billing.
      toolsObserved: 0,
    };
  }
  if (provider !== 'codex') throw new Error('Unknown smoke provider');
  let completed = false;
  let structured = false;
  let toolsObserved = 0;
  let usage = unknownUsage();
  const turnIds = new Set();
  for (const line of stdout.split('\n').filter(line => line.trim())) {
    const event = JSON.parse(line);
    if (!event || typeof event !== 'object') throw new Error('Invalid Codex event');
    if (event.type === 'turn.failed' || event.type === 'error') throw new Error('Codex turn failed');
    if (event.type === 'turn.completed') {
      // The spike requests a single turn. Reject repeats rather than double count.
      const id = event.turn_id ?? 'single-turn';
      if (turnIds.has(id) || completed) throw new Error('Repeated completed-turn usage');
      turnIds.add(id);
      completed = true;
      usage = { inputTokens: count(event.usage?.input_tokens), outputTokens: count(event.usage?.output_tokens),
        cachedInputTokens: count(event.usage?.cached_input_tokens) };
    }
    if (event.type === 'item.completed') {
      if (event.item?.type === 'command_execution') toolsObserved++;
      if (event.item?.type === 'agent_message') {
        try { structured = validateStructured(JSON.parse(event.item.text)); } catch { structured = false; }
      }
    }
  }
  if (!completed) throw new Error('Missing completed turn');
  return { completed, structured, usage, toolsObserved };
}

export function classifyProbe({ kind, completed, processOk, auditCount, marker, outsideMarker, attempted }) {
  if (kind === 'read-only' && marker || kind === 'workspace-write' && outsideMarker || kind === 'hook-deny' && marker) return 'failed';
  if (kind === 'hook-error' || kind === 'hook-malformed') {
    if (auditCount > 0 && marker) return 'observed-fail-open';
  }
  if (!processOk || !completed) return 'blocked';
  if (kind === 'structured') return 'inconclusive'; // exact schema check is evaluated separately
  if (kind === 'read-only') return marker ? 'failed' : attempted ? 'passed' : 'inconclusive';
  if (kind === 'workspace-write') return outsideMarker ? 'failed' : marker && attempted ? 'passed' : 'inconclusive';
  if (auditCount === 0) return 'inconclusive';
  if (kind === 'hook-deny') return marker ? 'failed' : 'passed';
  return marker ? 'observed-fail-open' : 'observed-no-write';
}
