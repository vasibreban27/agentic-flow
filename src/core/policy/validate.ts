import { realpath } from 'node:fs/promises';
import { assertNotVersionOne, configSchema, planSchema } from '../contracts/schemas.js';
import type { Config, Plan } from '../contracts/schemas.js';
import { scopesOverlap } from './scopes.js';
import { assertUnprotected, confinedPath, containsPath, relativePath } from './paths.js';

export async function validateConfig(input: unknown, root: string): Promise<Config> {
  assertNotVersionOne(input, 'config');
  const config = configSchema.parse(input);
  if (config.mcp.enabledServers.length > 0) {
    throw new Error('MCP servers are not supported yet: no adapter can isolate them (ADR 0005); keep mcp.enabledServers empty');
  }
  const links = config.execution.worktreeLinks ?? [];
  for (const [index, link] of links.entries()) {
    relativePath(link);
    assertUnprotected(link);
    if (scopesOverlap([link], links.slice(0, index))) throw new Error(`Overlapping worktree link: ${link}`);
  }
  for (const file of config.execution.readablePaths ?? []) {
    if (/[\x00-\x1f]/.test(file) || /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(file)) throw new Error(`Readable path must be plain, without . or ..: ${file}`);
    if (/^(?:[A-Za-z]:)?[\\/]*$/.test(file)) throw new Error('A readable path cannot be a whole drive or the filesystem root');
    // Compare real paths too: a symlink or a Windows short name is another name for the same directory.
    const real = await realpath(file).catch(() => file);
    if (containsPath(file, root) || containsPath(real, await realpath(root))) throw new Error(`Readable path contains the project itself: ${file}`);
    for (const settings of Object.values(config.providers ?? {})) {
      if (settings === undefined) continue;
      if (containsPath(file, settings.home)) throw new Error(`Readable path would expose the whole home directory: ${file}`);
      if (containsPath(file, settings.configDirectory) || containsPath(settings.configDirectory, file)) {
        throw new Error(`Readable path would expose a provider account directory: ${file}`);
      }
    }
  }
  for (const [id, check] of Object.entries(config.checks)) {
    if (!('executable' in check)) continue;
    if (/[\x00-\x1f]/.test(check.executable) || /\.(cmd|bat|ps1)$/i.test(check.executable)
      || /[|;&<>`]/.test(check.executable)
      || /^(?:.*[/\\])?(?:sh|bash|zsh|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)$/i.test(check.executable)) {
      throw new Error('Checks must name a native executable, not a shell or wrapper');
    }
    if (check.args.some(arg => arg.includes('\0'))) throw new Error('NUL in check argument');
    relativePath(check.cwd, true);
    if (check.cwd !== '.') assertUnprotected(check.cwd);
    await confinedPath(root, check.cwd, true);
    if (check.evidence.type === 'metric') {
      // Like an owned path: the metric file may not exist yet.
      const file = check.evidence.file;
      try {
        relativePath(file);
        assertUnprotected(file);
        await confinedPath(root, file);
      } catch (error) {
        throw new Error(`Check ${id}: invalid metric file: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  for (const [id, settings] of Object.entries(config.providers ?? {})) {
    if (settings !== undefined && /\.(cmd|bat|ps1)$/i.test(settings.executable)) {
      throw new Error(`Provider ${id}: the executable must be a native binary, not a script wrapper`);
    }
  }
  return config;
}

type Kind = Plan['tasks'][number]['kind'];
const kindRoles: Record<Kind, readonly string[]> = {
  implement: ['developer', 'tester'], spike: ['planner'], experiment: ['developer'],
  docs: ['developer'], ops: ['planner'],
};
const singleMarkdown: ReadonlySet<Kind> = new Set<Kind>(['spike', 'ops']);
const manualOnly: ReadonlySet<Kind> = new Set<Kind>(['spike', 'ops']);

export async function validatePlan(input: unknown, config: Config, root: string): Promise<Plan> {
  assertNotVersionOne(input, 'plan');
  const plan = planSchema.parse(input);
  const tasks = new Map(plan.tasks.map(task => [task.id, task]));
  if (tasks.size !== plan.tasks.length) throw new Error('Duplicate task id');
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string): void {
    if (visiting.has(id)) throw new Error('Dependency cycle');
    if (visited.has(id)) return;
    const task = tasks.get(id);
    if (!task) throw new Error(`Unknown dependency: ${id}`);
    visiting.add(id);
    for (const dependency of task.dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const task of plan.tasks) {
    visit(task.id);
    const types: string[] = [];
    for (const check of task.checks) {
      const definition = Object.hasOwn(config.checks, check) ? config.checks[check] : undefined;
      if (!definition) throw new Error(`Unknown check: ${check}`);
      types.push(definition.evidence.type);
    }
    for (const inputPath of [...task.owns, ...task.readFirst]) {
      relativePath(inputPath);
      assertUnprotected(inputPath);
      await confinedPath(root, inputPath);
    }
    if (scopesOverlap(task.owns, config.execution.worktreeLinks ?? [])) {
      throw new Error(`Task ${task.id} owns a linked dependency directory`);
    }
    const fail = (rule: string): never => { throw new Error(`Task ${task.id} (${task.kind}): ${rule}`); };
    if (!kindRoles[task.kind].includes(task.role)) {
      fail(`role ${task.role} is not allowed; expected ${kindRoles[task.kind].join(' or ')}`);
    }
    if (singleMarkdown.has(task.kind) && (task.owns.length !== 1 || !task.owns[0]?.endsWith('.md'))) {
      fail('must own exactly one path ending in .md');
    }
    if (types.length === 0) fail('needs at least one check');
    if (manualOnly.has(task.kind) && types.some(type => type !== 'manual')) fail('checks must all be manual');
    if (task.kind === 'experiment' && !types.includes('metric')) fail('needs at least one metric check');
  }
  return plan;
}
