import { FakeAdapter } from '../adapters/fake/index.js';
import { configSchema, defaultConfig, idSchema, parseState, planSchema } from '../core/contracts/schemas.js';
import { executeValidated } from '../core/contracts/execute.js';
import { confinedPath } from '../core/policy/paths.js';
import { validateConfig, validatePlan } from '../core/policy/validate.js';
import { approve, assertBinding, draftState, hash } from '../core/state/approval.js';
import { attest } from '../core/state/evidence.js';
import { runBuild } from '../core/workflow/build.js';
import { runCheck } from '../infrastructure/checks/run-check.js';
import { saveState } from '../infrastructure/filesystem/journal.js';
import { JsonStore } from '../infrastructure/filesystem/json-store.js';
import { discover } from '../infrastructure/discovery/scan.js';
import * as repository from '../infrastructure/git/repository.js';
import { composeBuildContext } from './context.js';
import { doctor } from './doctor.js';
import { headCommit, repositoryRoot } from './git.js';
import { z } from 'zod';

const help = `Agentic Flow M0-M3 foundation
  flow doctor
  flow init
  flow plan <goal> --provider fake --id <plan-id>
  flow approve <plan-id>
  flow status <plan-id>
  flow attest <plan-id> <check-id> [--task <task-id>] --confirm
  flow build <plan-id> --provider fake
  flow discover
  flow context <plan-id> <task-id>

Fake planning demonstrates validation and approval; it does not implement the goal.
Attest records that a person completed every item of a manual check's checklist.
Build runs approved tasks one at a time and commits each verified task from Flow.
Discover and context show the project profile and a task's composed prompt; no model is called.
The fake provider refuses workspace-write access, so a CLI build blocks on the first
task until real providers arrive; verify, resume and real providers are not available yet.`;

export async function runCli(args: readonly string[], cwd: string): Promise<unknown> {
  const [command, ...rest] = args;
  if (!command || command === '--help') {
    if (rest.length) throw new Error('Unexpected arguments');
    return help;
  }
  if (command === 'doctor') {
    if (rest.length) throw new Error('doctor takes no arguments');
    return doctor(cwd);
  }
  if (!['init', 'plan', 'approve', 'status', 'attest', 'build', 'discover', 'context'].includes(command)) throw new Error(`Unknown or unavailable command: ${command}`);
  if ((command === 'init' || command === 'discover') && rest.length) throw new Error(`${command} takes no arguments`);
  let id: string | undefined;
  let goal: string | undefined;
  let checkId: string | undefined;
  let taskId: string | null = null;
  if (command === 'attest') {
    const usage = 'Usage: flow attest <plan-id> <check-id> [--task <task-id>] --confirm';
    const [planArg, checkArg, ...options] = rest;
    if (planArg === undefined || checkArg === undefined) throw new Error(usage);
    let confirmed = false;
    for (let index = 0; index < options.length; index += 1) {
      if (options[index] === '--confirm' && !confirmed) confirmed = true;
      else if (options[index] === '--task' && taskId === null && options[index + 1] !== undefined) {
        index += 1;
        taskId = idSchema.parse(options[index]);
      } else throw new Error(usage);
    }
    id = idSchema.parse(planArg);
    checkId = idSchema.parse(checkArg);
    if (!confirmed) {
      throw new Error('Attestation requires --confirm: it records that a person completed every checklist item');
    }
  } else if (command === 'context') {
    if (rest.length !== 2) throw new Error('Usage: flow context <plan-id> <task-id>');
    id = idSchema.parse(rest[0]);
    taskId = idSchema.parse(rest[1]);
  } else if (command === 'build') {
    if (rest.length !== 3 || rest[1] !== '--provider' || rest[2] !== 'fake') {
      throw new Error('Usage: flow build <plan-id> --provider fake');
    }
    id = idSchema.parse(rest[0]);
  } else if (command === 'plan') {
    if (rest.length !== 5 || rest[1] !== '--provider' || rest[2] !== 'fake' || rest[3] !== '--id') {
      throw new Error('Usage: flow plan <goal> --provider fake --id <plan-id>');
    }
    goal = rest[0];
    id = idSchema.parse(rest[4]);
  } else if (command !== 'init' && command !== 'discover') {
    if (rest.length !== 1) throw new Error(`Usage: flow ${command} <plan-id>`);
    id = idSchema.parse(rest[0]);
  }
  const root = await repositoryRoot(cwd);
  const store = new JsonStore(root);
  if (command === 'init') return store.locked(async () => {
    if (await store.exists('config.json')) throw new Error('Flow already initialized; existing configuration was preserved');
    // A self-ignoring file avoids modifying the project's existing .gitignore.
    // It is deliberately created with exclusive open by the store's text helper.
    await store.initializeIgnore();
    const config = defaultConfig();
    await store.write('config.json', config);
    return { initialized: true, defaultProvider: 'fake', checks: Object.keys(config.checks), mcpServers: [] };
  });
  if (command === 'discover') {
    // Writes only the disposable discovery cache, inside an initialized .flow.
    if (!await store.exists('config.json')) throw new Error('Flow is not initialized; run flow init first');
    return store.locked(() => discover(root, store));
  }
  if (id === undefined) throw new Error('Missing plan id');
  const planId = id;
  const abort = new AbortController();
  const load = async () => {
    const config = await validateConfig(await store.read('config.json'), root);
    const plan = await validatePlan(await store.read(`plans/${planId}.json`), config, root);
    if (plan.id !== planId) throw new Error('Stored plan id mismatch');
    const state = parseState(await store.read(`state/${planId}.json`));
    return { config, plan, state };
  };
  if (command === 'status') {
    // No model or provider probe; no mutations. A concurrent atomic write can only
    // yield an old or new complete snapshot; incomplete drafts fail closed.
    const { config, plan, state } = await load();
    assertBinding(state, plan, config, await headCommit(root));
    return state;
  }
  return store.locked(async () => {
    if (command === 'context') {
      // A preview for a person: no model call, no state change; only the discovery cache may be written.
      const { config, plan, state } = await load();
      const task = plan.tasks.find(item => item.id === taskId);
      if (task === undefined) throw new Error(`Unknown task: ${taskId ?? ''}`);
      return composeBuildContext(root, store, plan, config, task, state);
    }
    const head = await headCommit(root);
    if (command === 'build') {
      const { config, plan, state } = await load();
      assertBinding(state, plan, config, head);
      const stored = async (name: string, parse: (input: unknown) => unknown) => {
        try { return hash(parse(await store.read(name))); } catch { return 'unreadable'; }
      };
      const final = await runBuild(state, plan, config, {
        git: {
          head: () => repository.head(root), branch: () => repository.branch(root),
          changes: () => repository.changes(root),
          commit: (paths, message) => repository.commit(root, paths, message),
        },
        adapter: new FakeAdapter([]), root,
        runCheck: async (checkId, check, taskId, commit) => (await runCheck({
          root, checkId, check, taskId, commit, now: () => new Date().toISOString(), signal: abort.signal,
        })).record,
        bindings: async () => ({
          planHash: await stored(`plans/${planId}.json`, input => planSchema.parse(input)),
          configHash: await stored('config.json', input => configSchema.parse(input)),
        }),
        isConfined: async file => { try { await confinedPath(root, file); return true; } catch { return false; } },
        compose: async (task, current) => (await composeBuildContext(root, store, plan, config, task, current)).prompt,
        save: next => saveState(store, planId, next), now: () => new Date().toISOString(), signal: abort.signal,
      });
      return { status: final.status, tasks: final.tasks, stop: final.stop };
    }
    if (command === 'approve') {
      const { config, plan, state } = await load();
      const approved = approve(state, plan, config, head, new Date().toISOString());
      await saveState(store, planId, approved);
      return approved;
    }
    if (command === 'attest') {
      if (checkId === undefined) throw new Error('Missing check id');
      const { config, plan, state } = await load();
      assertBinding(state, plan, config, head);
      const next = attest(state, plan, config, checkId, taskId, head, new Date().toISOString());
      await saveState(store, planId, next);
      return { attestation: next.attestations.at(-1), status: next.status };
    }
    const config = await validateConfig(await store.read('config.json'), root);
    if (await store.exists(`plans/${planId}.json`) || await store.exists(`state/${planId}.json`)) {
      throw new Error('Plan id already exists; use a new id');
    }
    const adapter = new FakeAdapter([{
      schemaVersion: 2, id: planId, goal, baseCommit: head, decisions: [],
      tasks: [{
        id: 'T1', title: 'Fake fixture: demonstrate a task contract', kind: 'implement', role: 'developer',
        dependsOn: [], owns: ['example.txt'], readFirst: [],
        acceptanceCriteria: ['Replace this fixture with a reviewed real plan in a later milestone'],
        checks: ['human-review'], risk: 'normal', tier: 'balanced',
      }],
    }]);
    const result = await executeValidated(adapter, {
      runId: planId, taskId: 'plan', role: 'planner', tier: config.routing.planner,
      cwd: root, prompt: goal ?? '', outputSchema: z.toJSONSchema(planSchema),
      access: 'read-only', timeoutMs: 1000, allowedMcpServers: [],
    }, planSchema, new AbortController().signal);
    if (result.status !== 'ok') throw new Error(`Fake provider failed: ${result.errorCode ?? result.status}`);
    const plan = await validatePlan(result.output, config, root);
    const state = draftState(plan, config, new Date().toISOString());
    await store.write(`plans/${planId}.json`, plan);
    await saveState(store, planId, state);
    return { demonstration: true, plan, state, usage: result.usage };
  });
}
