import type { AgentExecutionResult, AgentRequest, ProviderAdapter } from '../../core/contracts/adapter.js';
import { errorCodeSchema, unknownUsage, usageLedgerSchema, usageSchema } from '../../core/contracts/schemas.js';
import type { Config, UsageLedger } from '../../core/contracts/schemas.js';
import type { JsonStore } from './json-store.js';

const outcomes = ['ok', 'failed', 'blocked', 'cancelled'] as const;

export async function readLedger(store: JsonStore, planId: string): Promise<UsageLedger> {
  const name = `usage/${planId}.json`;
  if (!await store.exists(name)) return { schemaVersion: 1, planId, entries: [] };
  const ledger = usageLedgerSchema.parse(await store.read(name));
  if (ledger.planId !== planId) throw new Error('Usage ledger plan id mismatch');
  return ledger;
}

// Records every provider call of a plan. A call is reserved on disk before it is
// dispatched, so an interrupted call still counts and stays visible as `started`.
export class CallLedger {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly store: JsonStore, private readonly planId: string,
    private readonly config: Config, private readonly now: () => string) {}

  async spent(): Promise<number> { return (await readLedger(this.store, this.planId)).entries.length; }

  // Two parallel workers share one ledger file; updates run one after another.
  private update<T>(change: (ledger: UsageLedger) => T): Promise<T> {
    const next = this.queue.then(async () => {
      const ledger = await readLedger(this.store, this.planId);
      const result = change(ledger);
      await this.store.write(`usage/${this.planId}.json`, usageLedgerSchema.parse(ledger));
      return result;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  meter(adapter: ProviderAdapter, provider: string): ProviderAdapter {
    const models = provider === 'claude' || provider === 'codex' ? this.config.providers?.[provider]?.models : undefined;
    return {
      id: adapter.id,
      probe: () => adapter.probe(),
      execute: async (request: AgentRequest, signal: AbortSignal): Promise<AgentExecutionResult> => {
        const max = this.config.execution.maxAgentCalls;
        const seq = await this.update(ledger => {
          if (ledger.entries.length >= max) return null;
          return ledger.entries.push({
            seq: ledger.entries.length, startedAt: this.now(),
            phase: request.role === 'planner' ? 'plan' : request.role === 'reviewer' ? 'review' : 'task',
            taskId: request.taskId, role: request.role, tier: request.tier, provider,
            model: models?.[request.tier] ?? null, outcome: 'started', errorCode: null, durationMs: null,
            usage: { ...unknownUsage },
          }) - 1;
        });
        if (seq === null) {
          return { status: 'blocked', output: null, usage: { ...unknownUsage }, durationMs: 0, errorCode: 'POLICY_DENIED' };
        }
        let result: AgentExecutionResult | undefined;
        try {
          result = await adapter.execute(request, signal);
          return result;
        } finally {
          // The adapter's answer is still untrusted here; the caller validates it separately.
          const usage = usageSchema.safeParse(result?.usage);
          const code = errorCodeSchema.safeParse(result?.errorCode);
          const outcome = outcomes.find(item => item === result?.status) ?? 'failed';
          const duration = result?.durationMs;
          await this.update(ledger => {
            const entry = ledger.entries[seq];
            if (entry === undefined) throw new Error('Usage ledger lost a reserved call');
            entry.outcome = outcome;
            entry.errorCode = code.success ? code.data : null;
            entry.durationMs = typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? duration : null;
            if (usage.success) entry.usage = usage.data;
          });
        }
      },
    };
  }
}
