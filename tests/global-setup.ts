import { rm } from 'node:fs/promises';
import path from 'node:path';

export async function teardown(): Promise<void> {
  const home = process.env.FLOW_TEST_HOME;
  if (home === undefined || !path.basename(home).startsWith('agentic-flow-home-')) return;
  await rm(home, { recursive: true, force: true, maxRetries: 3 });
}
