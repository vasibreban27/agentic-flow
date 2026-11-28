import { runProcess } from '../infrastructure/process/runner.js';

export async function doctor(cwd: string, runner = runProcess) {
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
    probes, liveExecutionEnabled: false,
    limitations: [
      'M1 supports fake planning only. Help flags are advertisements, not verified capabilities.',
      'Authentication, structured responses, sandbox enforcement, hook denial/failure and MCP isolation are unverified.',
      'Provider execution requires later milestones and explicitly approved disposable smoke tests.',
      ...(process.platform === 'win32' ? ['WSL2 is the first target; Windows process-tree cleanup remains unverified.'] : []),
    ],
  };
}
