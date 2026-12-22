import { ClaudeAdapter } from '../adapters/claude/index.js';
import { CodexAdapter } from '../adapters/codex/index.js';
import { checkVersion } from '../adapters/compatibility.js';
import type { RuntimeOptions } from '../adapters/shared.js';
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
  const secret = (name: string) => process.env[name];
  const reads = { secret, ...(readablePaths === undefined ? {} : { readablePaths }), ...(worktreeLinks === undefined ? {} : { worktreeLinks }) };
  try {
    if (id === 'claude') {
      const settings = config.providers?.claude;
      if (settings === undefined) throw new NotConfigured(id);
      const options: RuntimeOptions = { ...settings, ...reads };
      return new ClaudeAdapter({ ...options, vet: (version, signal) => checkVersion('claude', version, options, item => new ClaudeAdapter(item), signal) });
    }
    const settings = config.providers?.codex;
    if (settings === undefined) throw new NotConfigured(id);
    const { reviewedHookHashes, ...runtime } = settings;
    const options: RuntimeOptions = { ...runtime, ...reads };
    return new CodexAdapter({ ...options, ...(reviewedHookHashes === undefined ? {} : { reviewedHookHashes }),
      vet: (version, signal) => checkVersion('codex', version, options, item => new CodexAdapter(item), signal) });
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
