#!/usr/bin/env node
import { runCli } from './app.js';

try {
  const result = await runCli(process.argv.slice(2), process.cwd());
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Flow failed');
  process.exitCode = 1;
}
