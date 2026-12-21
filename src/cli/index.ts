#!/usr/bin/env node
import { runCli } from './app.js';
import { exitCodeFor } from './exit-code.js';

try {
  const args = process.argv.slice(2);
  const result = await runCli(args, process.cwd());
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
  process.exitCode = exitCodeFor(args[0], result);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Flow failed');
  process.exitCode = 1;
}
