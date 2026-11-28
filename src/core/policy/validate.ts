import { configSchema, planSchema } from '../contracts/schemas.js';
import type { Config, Plan } from '../contracts/schemas.js';
import { assertUnprotected, confinedPath, relativePath } from './paths.js';

export async function validateConfig(input: unknown, root: string): Promise<Config> {
  const config = configSchema.parse(input);
  for (const check of Object.values(config.checks)) {
    if (/[\x00-\x1f]/.test(check.executable) || /\.(cmd|bat|ps1)$/i.test(check.executable)
      || /[|;&<>`]/.test(check.executable)
      || /^(?:.*[/\\])?(?:sh|bash|zsh|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)$/i.test(check.executable)) {
      throw new Error('Checks must name a native executable, not a shell or wrapper');
    }
    if (check.args.some(arg => arg.includes('\0'))) throw new Error('NUL in check argument');
    relativePath(check.cwd, true);
    if (check.cwd !== '.') assertUnprotected(check.cwd);
    await confinedPath(root, check.cwd, true);
  }
  return config;
}
export async function validatePlan(input: unknown, config: Config, root: string): Promise<Plan> {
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
    for (const check of task.checks) {
      if (!Object.hasOwn(config.checks, check)) throw new Error(`Unknown check: ${check}`);
    }
    for (const inputPath of [...task.owns, ...task.readFirst]) {
      relativePath(inputPath);
      assertUnprotected(inputPath);
      await confinedPath(root, inputPath);
    }
  }
  return plan;
}
