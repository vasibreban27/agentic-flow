import { mkdirSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Flow keeps worktree leases in the home directory. Tests get a disposable one, so
// they never leave leases in, or read Git settings from, the developer's own home.
const parent = process.env.FLOW_TEST_HOME ?? mkdtempSync(path.join(os.tmpdir(), 'agentic-flow-home-'));
process.env.FLOW_TEST_HOME = parent;
const home = path.join(parent, 'home');
mkdirSync(home, { recursive: true });

export default defineConfig({
  test: { env: { HOME: home, USERPROFILE: home }, globalSetup: ['tests/global-setup.ts'] },
});
