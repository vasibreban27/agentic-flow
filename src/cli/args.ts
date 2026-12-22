// Reads `--flag value` pairs and `--switch` flags in any order. Anything unknown, repeated or
// without a value is a usage error.
export function parseFlags(args: readonly string[], values: readonly string[], switches: readonly string[], usage: string) {
  const found = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]!;
    if (found.has(flag)) throw new Error(usage);
    if (switches.includes(flag)) found.set(flag, '');
    else if (values.includes(flag) && args[index + 1] !== undefined) {
      index += 1;
      found.set(flag, args[index]!);
    } else throw new Error(usage);
  }
  return found;
}
