import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/app.js';
import { providerReadiness } from '../src/cli/readiness.js';
import type { Config } from '../src/core/contracts/schemas.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { assetRoot } from '../src/infrastructure/assets/load.js';
import { defaultConfig, fixtureRepo, scriptedAdapter } from './helpers.js';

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
