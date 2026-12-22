import path from 'node:path';
import { claudeConfiguration } from '../adapters/claude/index.js';
import { codexConfiguration } from '../adapters/codex/index.js';
import { testedVersions } from '../adapters/versions.js';
import { configurationExists, projectHasConfiguration } from '../adapters/shared.js';
import type { ProviderAdapter } from '../core/contracts/adapter.js';
import type { Config } from '../core/contracts/schemas.js';
import { containsPath } from '../core/policy/paths.js';

const known = {
  claude: { ...claudeConfiguration, version: testedVersions.claude },
  codex: { ...codexConfiguration, version: testedVersions.codex },
};

// Checks whose executable the agents cannot start themselves. Flow still runs them after each task.
export function hiddenChecks(config: Config): string[] {
  const homes = Object.values(config.providers ?? {}).flatMap(settings => settings === undefined ? [] : [settings.home]);
  return Object.entries(config.checks).flatMap(([id, check]) => 'executable' in check
    && [...homes, '/mnt'].some(root => containsPath(root, check.executable))
    && !(config.execution.readablePaths ?? []).some(root => containsPath(root, check.executable)) ? [id] : []);
}

export interface ProviderReadiness { id: string; ready: boolean; reasons: string[] }

// Explains the adapters' own readiness gate. It starts no model and reads no
// provider file; the adapter still decides again before every call.
export async function providerReadiness(
  root: string, config: Config, adapterFor: (id: string) => ProviderAdapter,
): Promise<ProviderReadiness[]> {
  const found: ProviderReadiness[] = [];
  for (const id of ['claude', 'codex'] as const) {
    const settings = config.providers?.[id];
    if (settings === undefined) continue;
    const { account, project, version } = known[id];
    const reasons: string[] = [];
    if (!await configurationExists(settings.executable)) reasons.push('The executable does not exist');
    if (!await configurationExists(settings.configDirectory)) reasons.push('The config directory does not exist; create it and sign in with the provider CLI');
    if (await configurationExists(path.join(settings.configDirectory, account))) reasons.push(`The config directory contains ${account}, which Flow does not support`);
    if (await projectHasConfiguration(root, project)) reasons.push(`The project contains ${project.join(' or ')}, which Flow does not support`);
    let ready = false;
    try {
      const adapter = adapterFor(id);
      const capabilities = await adapter.probe();
      ready = capabilities.structuredOutput && capabilities.readOnlyMode && capabilities.workspaceSandbox;
      if (!ready && reasons.length === 0) reasons.push(adapter.problem?.() ?? `The native check failed: Flow needs version ${version} or later and a working sandbox`);
    } catch (error) { reasons.push(error instanceof Error ? error.message : String(error)); }
    found.push({ id, ready: ready && reasons.length === 0, reasons });
  }
  return found;
}
