import os from 'node:os';
import { idSchema } from '../core/contracts/schemas.js';
import type { Config } from '../core/contracts/schemas.js';

const configureUsage = `Usage: flow configure provider <claude|codex> --executable <path> --config-directory <path> --model <name> [--home <path>]
       flow configure check <check-id> [--timeout <seconds>] -- <executable> [argument...]
       flow configure mcp <server-id> --url <https-url> --purpose <text> [--token-env <NAME>] [--read <tool,tool>] [--write <tool,tool>]
       flow configure readable <absolute-directory>
       flow configure default <fake|claude|codex>`;

// Parses the arguments into one change of the configuration. The caller validates
// the result, so every configuration rule stays in one place.
export function parseConfigure(args: readonly string[]): { target: string; apply(config: Config): unknown } {
  const usage = () => new Error(configureUsage);
  const [kind, name, ...rest] = args;
  if (name === undefined) throw usage();
  if (kind === 'default') {
    if (rest.length > 0 || (name !== 'fake' && name !== 'claude' && name !== 'codex')) throw usage();
    return { target: 'defaultProvider', apply(config) {
      if (name !== 'fake' && config.providers?.[name] === undefined) throw new Error(`Provider ${name} is not configured; run flow configure provider ${name} first`);
      return { ...config, defaultProvider: name };
    } };
  }
  if (kind === 'readable') {
    if (rest.length > 0) throw usage();
    return { target: 'execution.readablePaths', apply(config) {
      const current = config.execution.readablePaths ?? [];
      if (current.includes(name)) throw new Error(`${name} is already readable`);
      return { ...config, execution: { ...config.execution, readablePaths: [...current, name] } };
    } };
  }
  const separator = kind === 'check' ? rest.indexOf('--') : -1;
  const flags = separator === -1 ? rest : rest.slice(0, separator);
  const allowed = kind === 'check' ? ['--timeout'] : kind === 'mcp' ? ['--url', '--purpose', '--token-env', '--read', '--write'] : ['--executable', '--config-directory', '--model', '--home'];
  const values = new Map<string, string>();
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index]!;
    const value = flags[index + 1];
    if (!allowed.includes(flag) || values.has(flag) || value === undefined) throw usage();
    values.set(flag, value);
  }
  if (kind === 'provider' && (name === 'claude' || name === 'codex')) {
    const executable = values.get('--executable');
    const configDirectory = values.get('--config-directory');
    const model = values.get('--model');
    if (executable === undefined || configDirectory === undefined || model === undefined) throw usage();
    const settings = {
      executable, configDirectory, home: values.get('--home') ?? os.homedir(),
      models: { economy: model, balanced: model, advanced: model },
    };
    return { target: `providers.${name}`, apply(config) {
      if (config.providers?.[name] !== undefined) throw new Error(`providers.${name} already exists; edit .flow/config.json to change it`);
      return { ...config, providers: { ...config.providers, [name]: settings } };
    } };
  }
  if (kind === 'mcp') {
    const [url, purpose] = [values.get('--url'), values.get('--purpose')];
    if (url === undefined || purpose === undefined) throw usage();
    const id = idSchema.parse(name);
    const tools = (flag: string) => values.get(flag)?.split(',') ?? [];
    const server = { url, purpose, tokenEnv: values.get('--token-env') ?? null, readTools: tools('--read'), writeTools: tools('--write') };
    return { target: `mcp.servers.${id}`, apply(config) {
      if (Object.hasOwn(config.mcp.servers ?? {}, id)) throw new Error(`mcp.servers.${id} already exists; edit .flow/config.json to change it`);
      return { ...config, mcp: { enabledServers: [...new Set([...config.mcp.enabledServers, id])], servers: { ...config.mcp.servers, [id]: server } } };
    } };
  }
  if (kind === 'check') {
    const [executable, ...checkArgs] = separator === -1 ? [] : rest.slice(separator + 1);
    if (executable === undefined) throw usage();
    const id = idSchema.parse(name);
    const timeoutSeconds = Number(values.get('--timeout') ?? 300);
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1) throw new Error('--timeout must be a whole number of seconds');
    const check = { executable, args: checkArgs, cwd: '.', timeoutSeconds, evidence: { type: 'exit-code' } };
    return { target: `checks.${id}`, apply(config) {
      if (Object.hasOwn(config.checks, id)) throw new Error(`checks.${id} already exists; edit .flow/config.json to change it`);
      return { ...config, checks: { ...config.checks, [id]: check } };
    } };
  }
  throw usage();
}
