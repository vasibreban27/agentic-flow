#!/usr/bin/env node
// No model invocation. Reports adapter readiness without inspecting auth files.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ClaudeAdapter } from '../../dist/adapters/claude/index.js';
import { CodexAdapter } from '../../dist/adapters/codex/index.js';
import { validateConfig } from '../../dist/core/policy/validate.js';

const root = process.argv[2];
if (!root || !path.isAbsolute(root)) throw new Error('Usage: node scripts/m3-smoke/probe.mjs <absolute-smoke-repo>');
const config = await validateConfig(JSON.parse(await readFile(path.join(root, '.flow/config.json'), 'utf8')), root);
const claude = config.providers?.claude;
const codex = config.providers?.codex;
if (!claude || !codex) throw new Error('Both providers must be configured');
const { reviewedHookHashes, ...codexRuntime } = codex;
console.log(JSON.stringify({
  claude: await new ClaudeAdapter(claude).probe(),
  codex: await new CodexAdapter({ ...codexRuntime, reviewedHookHashes }).probe(),
}, null, 2));
