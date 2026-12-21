import type { Usage, UsageLedger } from '../contracts/schemas.js';

type Entry = UsageLedger['entries'][number];
const fields = ['inputTokens', 'outputTokens', 'cachedInputTokens', 'reasoningTokens', 'estimatedCostUsd'] as const;

// `total` covers only the calls that reported the field; null means nobody did.
export interface FieldTotal { total: number | null; reportedBy: number }

function fieldTotal(entries: readonly Entry[], field: keyof Usage): FieldTotal {
  const known = entries.map(entry => entry.usage[field]).filter(value => value !== null);
  return { total: known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0), reportedBy: known.length };
}
function count(values: readonly string[]): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const value of values) totals[value] = (totals[value] ?? 0) + 1;
  return totals;
}

// Providers define token fields differently (cache in or out of input), so token
// totals are kept per provider and never added across providers.
export function summarizeUsage(ledger: UsageLedger, maxAgentCalls: number | null) {
  const { entries } = ledger;
  const complete = entries.filter(entry => entry.usage.inputTokens !== null && entry.usage.outputTokens !== null).length;
  return {
    planId: ledger.planId, calls: entries.length, maxAgentCalls,
    coverage: entries.length === 0 ? 'none' : complete === entries.length ? 'complete' : 'partial',
    callsWithTokens: complete,
    phases: count(entries.map(entry => entry.phase)), outcomes: count(entries.map(entry => entry.outcome)),
    providers: [...new Set(entries.map(entry => entry.provider))].map(provider => {
      const own = entries.filter(entry => entry.provider === provider);
      return {
        provider, calls: own.length, models: [...new Set(own.map(entry => entry.model))],
        durationMs: own.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0),
        ...Object.fromEntries(fields.map(field => [field, fieldTotal(own, field)])) as Record<keyof Usage, FieldTotal>,
      };
    }),
    entries,
  };
}
