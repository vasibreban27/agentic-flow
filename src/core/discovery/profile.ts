import { maxProfileEntries } from '../contracts/schemas.js';
import type { Profile } from '../contracts/schemas.js';

type Ecosystem = Profile['modules'][number]['ecosystem'];
export type Classified = Omit<Profile, 'key' | 'truncated' | 'fileCount'>;

const manifestNames: ReadonlyMap<string, Ecosystem> = new Map<string, Ecosystem>([
  ['package.json', 'node'], ['pom.xml', 'jvm'], ['build.gradle', 'jvm'], ['build.gradle.kts', 'jvm'],
  ['settings.gradle', 'jvm'], ['settings.gradle.kts', 'jvm'], ['pyproject.toml', 'python'],
  ['requirements.txt', 'python'], ['setup.py', 'python'], ['go.mod', 'go'], ['Cargo.toml', 'rust'],
  ['composer.json', 'php'], ['CMakeLists.txt', 'cmake'], ['Gemfile', 'ruby'], ['mix.exs', 'elixir'],
  ['Package.swift', 'swift'], ['pubspec.yaml', 'dart'],
]);
const manifestSuffixes: readonly (readonly [string, Ecosystem])[] = [['.csproj', 'dotnet'], ['.sln', 'dotnet']];
const ciRoots: ReadonlySet<string> = new Set(['.gitlab-ci.yml', 'Jenkinsfile', 'azure-pipelines.yml', '.circleci/config.yml']);
const instructionNames: ReadonlySet<string> = new Set(['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md']);

// Plain code-unit order: independent of locale and platform.
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function ecosystemOf(name: string): Ecosystem | undefined {
  const exact = manifestNames.get(name);
  if (exact !== undefined) return exact;
  return manifestSuffixes.find(([suffix]) => name.endsWith(suffix) && name.length > suffix.length)?.[1];
}

// Names only. A manifest never implies a framework or a runnable command.
export function classify(paths: readonly string[]): Classified {
  const unique = [...new Set(paths)].sort(order);
  const groups = new Map<string, { path: string; ecosystem: Ecosystem; manifests: string[] }>();
  const ci: string[] = [];
  const instructions: string[] = [];
  for (const file of unique) {
    const slash = file.lastIndexOf('/');
    const dir = slash === -1 ? '.' : file.slice(0, slash);
    const name = slash === -1 ? file : file.slice(slash + 1);
    const ecosystem = ecosystemOf(name);
    if (ecosystem !== undefined) {
      const key = `${dir}\0${ecosystem}`;
      const group = groups.get(key) ?? { path: dir, ecosystem, manifests: [] };
      group.manifests.push(file);
      groups.set(key, group);
    }
    if (ciRoots.has(file) || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file)) ci.push(file);
    if (instructionNames.has(name) || /(?:^|\/)\.claude\/rules\/[^/]+\.md$/.test(file)) instructions.push(file);
  }
  const modules = [...groups.values()]
    .sort((a, b) => order(a.path, b.path) || order(a.ecosystem, b.ecosystem))
    .slice(0, maxProfileEntries)
    .map(group => ({ ...group, manifests: group.manifests.slice(0, 64) }));
  return { schemaVersion: 1, modules, ci: ci.slice(0, maxProfileEntries), instructions: instructions.slice(0, maxProfileEntries) };
}
