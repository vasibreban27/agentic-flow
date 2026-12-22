import { runProcess } from '../infrastructure/process/runner.js';
import type { ProviderReadiness } from './readiness.js';

// `configured` describes the current repository; null when it has no Flow configuration.
export async function doctor(cwd: string, runner = runProcess, configured: ProviderReadiness[] | null = null,
  hidden: readonly string[] = []) {
  const definitions = [
    { id: 'git', executable: 'git', args: ['--version'], flags: [] },
    { id: 'claude', executable: 'claude', args: ['--help'], flags: ['--json-schema', '--permission-mode', '--strict-mcp-config'] },
    { id: 'codex', executable: 'codex', args: ['exec', '--help'], flags: ['--json', '--output-schema', '--sandbox'] },
  ];
  const probes = await Promise.all(definitions.map(async definition => {
    const version = await runner({ executable: definition.executable, args: ['--version'], cwd, timeoutMs: 5000, maxOutputBytes: 65536 });
    const help = definition.id === 'git' ? version : await runner({
      executable: definition.executable, args: definition.args, cwd, timeoutMs: 5000, maxOutputBytes: 131072,
    });
    const available = version.reason === 'exit' && version.exitCode === 0;
    const advertisedFlags = definition.flags.filter(flag => help.reason === 'exit' && help.exitCode === 0 && help.stdout.includes(flag));
    return {
      id: definition.id, available, version: available ? version.stdout.trim().slice(0, 256) : null,
      probeReason: version.reason, advertisedFlags,
      diagnosticWarning: version.stderr.length > 0 || help.stderr.length > 0,
      securityVerified: false,
    };
  }));
  return {
    schemaVersion: 1, node: process.versions.node, platform: process.platform,
    nodeSupported: Number(process.versions.node.split('.')[0]) >= 22,
    probes, configured, liveExecutionEnabled: configured?.some(provider => provider.ready) ?? false,
    limitations: [
      'Help flags are advertisements, not verified capabilities. `configured` shows what Flow would actually run.',
      'Ready means the local prerequisites passed. Sign-in, quota and model access are checked only by a real call.',
      'Remote MCP servers are not contacted here; run flow mcp to check them.',
      ...(hidden.length > 0 ? [`Agents cannot run these checks while they work, only Flow can afterwards: ${hidden.join(', ')}. To allow it: flow configure readable <directory of the tool>`] : []),
      ...(process.platform === 'win32' ? ['Real providers run only on Linux or WSL2.'] : []),
    ],
  };
}
