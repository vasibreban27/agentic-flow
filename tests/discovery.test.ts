import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectProfileSchema } from '../src/core/contracts/schemas.js';
import { classify } from '../src/core/discovery/profile.js';
import { JsonStore } from '../src/infrastructure/filesystem/json-store.js';
import { discover } from '../src/infrastructure/discovery/scan.js';
import { fixtureRepo, git } from './helpers.js';

const put = async (root: string, file: string, content = '{}\n') => {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), content);
};

async function polyglot() {
  const root = await fixtureRepo();
  await put(root, '.gitignore', 'node_modules/\n');
  await put(root, 'package.json');
  await put(root, 'services/api/pyproject.toml', '[project]\n');
  await put(root, 'services/api/requirements.txt', 'x\n');
  await put(root, 'tools/cli/go.mod', 'module x\n');
  await put(root, 'tools/cli/Cargo.toml', '[package]\n');
  await put(root, '.github/workflows/ci.yml', 'on: push\n');
  await put(root, 'AGENTS.md', 'rules\n');
  await put(root, '.claude/rules/x.md', 'rule\n');
  await put(root, 'node_modules/pkg/package.json');
  await git(root, ['add', '-A']);
  await git(root, ['-c', 'user.name=Flow Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'polyglot']);
  await put(root, 'untracked/Gemfile', "source 'x'\n");
  return root;
}

describe('classify', () => {
  it('groups manifests into modules per directory and ecosystem, sorted', () => {
    const result = classify([
      'tools/cli/Cargo.toml', 'tools/cli/go.mod', 'package.json', 'app/App.csproj', 'app/App.sln',
      'build.gradle.kts', 'settings.gradle', 'src/index.ts', 'Jenkinsfile', '.circleci/config.yml',
      '.github/workflows/a.yaml', '.github/workflows/b.yml', '.github/workflows/readme.md',
      'docs/CONTRIBUTING.md', '.claude/rules/r.md', 'pkg/.claude/rules/s.md', 'CLAUDE.md', 'x/.claude/rules/deep/t.md',
    ]);
    expect(result.modules).toEqual([
      { path: '.', ecosystem: 'jvm', manifests: ['build.gradle.kts', 'settings.gradle'] },
      { path: '.', ecosystem: 'node', manifests: ['package.json'] },
      { path: 'app', ecosystem: 'dotnet', manifests: ['app/App.csproj', 'app/App.sln'] },
      { path: 'tools/cli', ecosystem: 'go', manifests: ['tools/cli/go.mod'] },
      { path: 'tools/cli', ecosystem: 'rust', manifests: ['tools/cli/Cargo.toml'] },
    ]);
    expect(result.ci).toEqual(['.circleci/config.yml', '.github/workflows/a.yaml', '.github/workflows/b.yml', 'Jenkinsfile']);
    expect(result.instructions).toEqual(['.claude/rules/r.md', 'CLAUDE.md', 'docs/CONTRIBUTING.md', 'pkg/.claude/rules/s.md']);
  });
  it('is independent of input order and never infers a framework', () => {
    const paths = ['b/package.json', 'a/package.json', 'a/pom.xml'];
    expect(classify(paths)).toEqual(classify([...paths].reverse()));
    expect(JSON.stringify(classify(paths))).not.toMatch(/react|spring|express|npm/i);
  });
});

describe('discover', { timeout: 60_000 }, () => {
  it('finds tracked and non-ignored files only, per module, in a fixed order', async () => {
    const root = await polyglot();
    const profile = await discover(root, new JsonStore(root));
    expect(projectProfileSchema.parse(profile)).toEqual(profile);
    expect(profile.modules.map(module => `${module.path}:${module.ecosystem}`)).toEqual([
      '.:node', 'services/api:python', 'tools/cli:go', 'tools/cli:rust', 'untracked:ruby',
    ]);
    expect(profile.modules.find(module => module.path === 'services/api')?.manifests)
      .toEqual(['services/api/pyproject.toml', 'services/api/requirements.txt']);
    expect(JSON.stringify(profile)).not.toContain('node_modules');
    expect(profile.ci).toEqual(['.github/workflows/ci.yml']);
    expect(profile.instructions).toEqual(['.claude/rules/x.md', 'AGENTS.md']);
    expect(profile.truncated).toBe(false);
    expect(profile.fileCount).toBeGreaterThan(8);
    expect(await discover(root, new JsonStore(root))).toEqual(profile);
  });
  it('skips the Flow directory and reports truncation at a small cap', async () => {
    const root = await polyglot();
    const store = new JsonStore(root);
    await store.write('plans/x.json', {});
    const full = await discover(root, store);
    expect(JSON.stringify(full)).not.toContain('.flow');
    const small = await discover(root, store, 3);
    expect(small).toMatchObject({ truncated: true, fileCount: 3 });
    expect(small.key).not.toBe(full.key);
  });
  it('returns a cache hit without rewriting and changes the key with manifest content', async () => {
    const root = await polyglot();
    const store = new JsonStore(root);
    const first = await discover(root, store);
    const file = path.join(root, '.flow', 'cache', 'discovery.json');
    const past = new Date('2020-01-01T00:00:00Z');
    await utimes(file, past, past);
    const before = await readFile(file, 'utf8');
    const second = await discover(root, store);
    expect(second.key).toBe(first.key);
    expect((await stat(file)).mtime.getTime()).toBe(past.getTime());
    expect(await readFile(file, 'utf8')).toBe(before);

    await put(root, 'package.json', '{"name":"changed"}\n');
    const third = await discover(root, store);
    expect(third.key).not.toBe(first.key);
    expect((await store.read('cache/discovery.json') as { key: string }).key).toBe(third.key);
    // A non-classified file does not invalidate the key.
    await put(root, 'src/other.ts', 'x\n');
    expect((await discover(root, store)).key).toBe(third.key);
  });
  it('ignores and rewrites a corrupt or invalid cache', async () => {
    const root = await polyglot();
    const store = new JsonStore(root);
    const first = await discover(root, store);
    const file = path.join(root, '.flow', 'cache', 'discovery.json');
    await writeFile(file, '{not json');
    expect(await discover(root, store)).toEqual(first);
    expect(await store.read('cache/discovery.json')).toEqual(first);
    await writeFile(file, JSON.stringify({ ...first, extra: true }));
    expect(await discover(root, store)).toEqual(first);
    expect(await store.read('cache/discovery.json')).toEqual(first);
  });
  it('uses a marker, not content, for an oversized manifest', async () => {
    const root = await polyglot();
    const store = new JsonStore(root);
    await put(root, 'package.json', `${'a'.repeat(300 * 1024)}\n`);
    const first = await discover(root, store);
    await put(root, 'package.json', `${'b'.repeat(300 * 1024)}\n`);
    expect((await discover(root, store)).key).toBe(first.key);
  });
});
