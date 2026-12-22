// Versions whose isolation was tested by hand. Older ones are refused; newer ones must first pass
// the local compatibility check (compatibility.ts).
export const testedVersions = { claude: '2.1.332', codex: '0.172.0' } as const;

const patterns = { claude: /^(\d{1,6}\.\d{1,6}\.\d{1,6}) \(Claude Code\)$/, codex: /^codex-cli (\d{1,6}\.\d{1,6}\.\d{1,6})$/ };

export function readVersion(provider: keyof typeof testedVersions, output: string): string | null {
  return patterns[provider].exec(output.trim())?.[1] ?? null;
}
export function compareVersions(left: string, right: string): number {
  const [a, b] = [left, right].map(version => version.split('.').map(Number)) as [number[], number[]];
  for (let index = 0; index < 3; index += 1) {
    const difference = a[index]! - b[index]!;
    if (difference !== 0) return difference;
  }
  return 0;
}
