#!/usr/bin/env node
// Explicit opt-in live build: simulate process loss immediately after one verified task checkpoint.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { composeBuildContext } from '../../dist/cli/context.js';
import { createAdapter } from '../../dist/cli/providers.js';
import { parseState } from '../../dist/core/contracts/schemas.js';
import { confinedPath } from '../../dist/core/policy/paths.js';
import { validateConfig, validatePlan } from '../../dist/core/policy/validate.js';
import { assertBinding, hash } from '../../dist/core/state/approval.js';
import { runBuild } from '../../dist/core/workflow/build.js';
import { runCheck } from '../../dist/infrastructure/checks/run-check.js';
import { saveState } from '../../dist/infrastructure/filesystem/journal.js';
import { JsonStore } from '../../dist/infrastructure/filesystem/json-store.js';
import * as git from '../../dist/infrastructure/git/repository.js';

const [root, planId, approval] = process.argv.slice(2);
if (approval !== '--approve-live' || !root || !path.isAbsolute(root) || !planId || process.platform !== 'linux') {
  throw new Error('Usage on Linux: node scripts/m3-smoke/interrupt-after-verified.mjs <absolute-disposable-repo> <plan-id> --approve-live');
}
const store = new JsonStore(root);
await store.locked(async () => {
const config = await validateConfig(JSON.parse(await readFile(path.join(root, '.flow/config.json'), 'utf8')), root);
const plan = await validatePlan(await store.read(`plans/${planId}.json`), config, root);
const state = parseState(await store.read(`state/${planId}.json`));
if (state.status !== 'approved' || plan.tasks.length !== 1 || plan.tasks[0].kind !== 'implement') {
  throw new Error('Expected one approved implement task in a disposable repository');
}
assertBinding(state, plan, config, await git.head(root));
const now = () => new Date().toISOString();
try {
  const result = await runBuild(state, plan, config, {
    root, adapter: createAdapter('codex', config), signal: new AbortController().signal, now,
    git: {
      head: () => git.head(root), branch: () => git.branch(root), changes: () => git.changes(root),
      commit: (paths, message) => git.commit(root, paths, message),
    },
    runCheck: async (checkId, check, taskId, commit) => (await runCheck({
      root, checkId, check, taskId, commit, now,
    })).record,
    bindings: async () => ({
      planHash: hash(await store.read(`plans/${planId}.json`)),
      configHash: hash(await store.read('config.json')),
    }),
    isConfined: async file => { try { await confinedPath(root, file); return true; } catch { return false; } },
    compose: async (task, current) => (await composeBuildContext(root, store, plan, config, task, current)).prompt,
    save: async next => {
      await saveState(store, planId, next);
      if (next.lastEvent.event === 'task-verified') throw new Error('SMOKE_INTERRUPT_AFTER_VERIFIED');
    },
  });
  throw new Error(`Build ended ${result.status} before the interruption checkpoint`);
} catch (error) {
  if (error instanceof Error && error.message === 'SMOKE_INTERRUPT_AFTER_VERIFIED') {
    const saved = parseState(await store.read(`state/${planId}.json`));
    console.log(JSON.stringify({ simulatedInterruption: true, status: saved.status,
      task: saved.tasks[0], expectedHead: saved.expectedHead }, null, 2));
  } else throw error;
}
});
