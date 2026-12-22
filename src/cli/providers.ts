import { ClaudeAdapter } from '../adapters/claude/index.js';
import { CodexAdapter } from '../adapters/codex/index.js';
import { FakeAdapter } from '../adapters/fake/index.js';
import type { ProviderAdapter } from '../core/contracts/adapter.js';
import type { Config } from '../core/contracts/schemas.js';

// Tests pass this to runCli to script every provider id; production passes nothing.
export type AdapterFactory = (id: string, config: Config) => ProviderAdapter;

// The only place that constructs real adapters, and only from the approved configuration.
export function createAdapter(id: string, config: Config, outputs: readonly unknown[] = []): ProviderAdapter {
  if (id === 'fake') return new FakeAdapter(outputs);
  if (id !== 'claude' && id !== 'codex') throw new Error(`Unknown provider: ${id}`);
  const { readablePaths, worktreeLinks } = config.execution;
  const reads = { ...(readablePaths === undefined ? {} : { readablePaths }), ...(worktreeLinks === undefined ? {} : { worktreeLinks }) };
  try {
    if (id === 'claude') {
      const settings = config.providers?.claude;
      if (settings === undefined) throw new NotConfigured(id);
      return new ClaudeAdapter({ ...settings, ...reads });
    }
    const settings = config.providers?.codex;
    if (settings === undefined) throw new NotConfigured(id);
    const { reviewedHookHashes, ...runtime } = settings;
    return new CodexAdapter({ ...runtime, ...reads, ...(reviewedHookHashes === undefined ? {} : { reviewedHookHashes }) });
  } catch (error) {
    if (error instanceof NotConfigured) {
      throw new Error(`Provider ${id} is not configured: add providers.${id} to .flow/config.json`);
    }
    throw new Error(`Provider ${id} cannot run here: ${error instanceof Error ? error.message : String(error)}`);
  }
}
class NotConfigured extends Error {
  constructor(readonly provider: string) { super(`Provider ${provider} is not configured`); }
}
