import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import { providerReadiness } from '../src/cli/readiness.js';
import type { Config } from '../src/core/contracts/schemas.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { assetRoot } from '../src/infrastructure/assets/load.js';
import { defaultConfig, fixtureRepo, scriptedAdapter, tempRoot } from './helpers.js';

const provider = ['provider', 'claude', '--executable', '/opt/claude', '--config-directory', '/opt/account', '--model', 'sonnet'];
async function repo() {
  const root = await fixtureRepo();
  await runCli(['init'], root);
  return { root, configure: (...args: string[]) => runCli(['configure', ...args], root), read: () => new JsonStore(root).read('config.json') as Promise<Config> };
}

describe('flow configure', { timeout: 60_000 }, () => {
  it('adds a provider and a check and keeps everything else', async () => {
    const h = await repo();
    const before = await h.read();
    expect(await h.configure(...provider)).toMatchObject({ configured: 'providers.claude' });
    // Everything after `--` belongs to the check, even when it looks like a flag.
    await h.configure('check', 'unit', '--timeout', '120', '--', '/usr/bin/python3', '-m', 'pytest', '--timeout', '5');
    expect(await h.read()).toEqual({ ...before,
      providers: { claude: { executable: '/opt/claude', configDirectory: '/opt/account', home: os.homedir(),
        models: { economy: 'sonnet', balanced: 'sonnet', advanced: 'sonnet' } } },
      checks: { ...before.checks, unit: { executable: '/usr/bin/python3', args: ['-m', 'pytest', '--timeout', '5'], cwd: '.',
        timeoutSeconds: 120, evidence: { type: 'exit-code' } } } });
  });

  it('refuses bad input and existing entries without changing the file', async () => {
    const h = await repo();
    await h.configure(...provider);
    const file = path.join(h.root, '.flow/config.json');
    const before = await readFile(file, 'utf8');
    for (const [args, message] of [
      [provider, 'already exists'],
      [['check', 'human-review', '--', '/bin/true'], 'already exists'],
      [['check', 'unit', '--', '/bin/bash', '-c', 'x'], 'not a shell'],
      [['check', 'unit', '--timeout', 'soon', '--', '/bin/true'], 'whole number of seconds'],
      [['check', 'unit', '/bin/true'], 'Usage: flow configure'],
      [['check', 'unit', '--'], 'Usage: flow configure'],
      [['provider', 'other', ...provider.slice(2)], 'Usage: flow configure'],
      [['provider', 'codex', '--model', 'm'], 'Usage: flow configure'],
      [['provider', 'codex', '--executable', 'codex', '--config-directory', '/opt/c', '--model', 'm'], 'absolute path'],
      [[], 'Usage: flow configure'],
    ] as [string[], string][]) await expect(h.configure(...args), args.join(' ')).rejects.toThrow(message);
    expect(await readFile(file, 'utf8')).toBe(before);
    await expect(runCli(['configure', ...provider], await fixtureRepo())).rejects.toThrow('flow init');
  });
});

describe('readable directories', { timeout: 60_000 }, () => {
  it('adds a directory, passes it to the adapter and refuses unsafe ones', async () => {
    const h = await repo();
    await h.configure('provider', 'claude', '--executable', '/opt/claude', '--config-directory', '/home/me/.config/account', '--model', 'sonnet', '--home', '/home/me');
    await h.configure('check', 'unit', '--', '/home/me/venv/bin/python', '-m', 'pytest');
    await h.configure('check', 'system', '--', '/usr/bin/true');
    const adapter = scriptedAdapter(() => { throw new Error('no model call'); });
    const notes = async () => (await runCli(['doctor'], h.root, { adapter: () => adapter }) as { limitations: string[] }).limitations.join('\n');
    expect(await notes()).toContain('only Flow can afterwards: unit.');
    // Another name for the project, like a symlink or a Windows short name.
    const alias = path.join(await tempRoot(), 'alias');
    await symlink(h.root, alias, 'junction');
    const before = await h.read();
    for (const [target, message] of [
      ['venv', 'absolute path'], ['/', 'whole drive'], ['C:\\', 'whole drive'], ['/home', 'home directory'], ['/home/me/', 'home directory'],
      ['/home/me/.config', 'account directory'], ['/home/me/.config/account/x', 'account directory'], ['/home/me/venv/../.ssh', 'without . or ..'],
      [h.root, 'contains the project'], [alias, 'contains the project'],
    ] as [string, string][]) await expect(h.configure('readable', target), target).rejects.toThrow(message);
    expect(await h.read()).toEqual(before);
    expect(await h.configure('readable', '/home/me/venv')).toMatchObject({ configured: 'execution.readablePaths' });
    await expect(h.configure('readable', '/home/me/venv')).rejects.toThrow('already readable');
    expect((await h.read()).execution.readablePaths).toEqual(['/home/me/venv']);
    expect(await notes()).not.toContain('only Flow can afterwards');
  });
});

describe('provider readiness', { timeout: 60_000 }, () => {
  it('names what blocks a provider and is ready only when nothing does', async () => {
    const root = await fixtureRepo();
    const account = path.join(root, 'account');
    const executable = path.join(root, 'claude');
    const config: Config = { ...defaultConfig(), providers: { claude: { executable, home: root, configDirectory: account,
      models: { economy: 'm', balanced: 'm', advanced: 'm' } } } };
    const check = async () => (await providerReadiness(root, config, () => scriptedAdapter(() => ({}))))[0]!;
    expect((await check()).reasons).toEqual([
      'The executable does not exist', expect.stringContaining('config directory does not exist')]);
    await mkdir(account);
    await writeFile(executable, '');
    expect(await check()).toEqual({ id: 'claude', ready: true, reasons: [] });
    await writeFile(path.join(account, 'settings.json'), '{}');
    await mkdir(path.join(root, '.claude'));
    await writeFile(path.join(root, '.claude/settings.json'), '{}');
    const blocked = await check();
    expect(blocked.ready).toBe(false);
    expect(blocked.reasons).toEqual([expect.stringContaining('settings.json'), expect.stringContaining('The project contains')]);
  });

  it('doctor reports configured providers of this repository without a model call', async () => {
    const h = await repo();
    await h.configure(...provider);
    const adapter = scriptedAdapter(() => { throw new Error('no model call'); });
    expect(await runCli(['doctor'], h.root, { adapter: () => adapter })).toMatchObject({
      liveExecutionEnabled: false, configured: [{ id: 'claude', ready: false }] });
    expect(await runCli(['doctor'], await fixtureRepo())).toMatchObject({ configured: null });
  });
});

it('packages the runtime assets next to dist', async () => {
  const manifest = JSON.parse(await readFile(path.join(assetRoot, 'package.json'), 'utf8')) as { files: string[]; bin: { flow: string } };
  expect(manifest.files).toEqual(['dist', 'agents', 'skills']);
  expect(manifest.bin.flow.startsWith('dist/')).toBe(true);
});
