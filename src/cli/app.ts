import { FakeAdapter } from '../adapters/fake/index.js';
import type { McpGrant } from '../core/contracts/adapter.js';
import type { Check, Config, Plan, State, TaskFailure } from '../core/contracts/schemas.js';
import { configSchema, defaultConfig, idSchema, mcpServerSchema, parseState, planSchema, reviewReportSchema, taskFailureSchema } from '../core/contracts/schemas.js';
import { executeValidated } from '../core/contracts/execute.js';
import { assertUnprotected, confinedPath } from '../core/policy/paths.js';
import { externalWrites, plannerGrants, planOutputSchema, taskGrants } from '../core/policy/mcp.js';
import { assertShortcutPlan, assertShortcutReady } from '../core/policy/shortcuts.js';
import { validateConfig, validatePlan } from '../core/policy/validate.js';
import { approve, assertBinding, draftState, hash } from '../core/state/approval.js';
import { attest } from '../core/state/evidence.js';
import { redact } from '../core/context/redact.js';
import { runBuild } from '../core/workflow/build.js';
import type { BuildPorts } from '../core/workflow/build.js';
import { fixTask, runFix } from '../core/workflow/fix.js';
import { callReviewer, isBlocking, reviewDiffLimit } from '../core/workflow/review.js';
import { runVerify } from '../core/workflow/verify.js';
import { summarizeUsage } from '../core/usage/summary.js';
import { block, complete, reconcile } from '../core/workflow/transitions.js';
import { runCheck } from '../infrastructure/checks/run-check.js';
import { CallLedger, readLedger } from '../infrastructure/filesystem/usage-ledger.js';
import { saveState } from '../infrastructure/filesystem/journal.js';
import { JsonStore } from '../infrastructure/filesystem/json-store.js';
import { discover } from '../infrastructure/discovery/scan.js';
import { readReviewDiff } from '../infrastructure/git/review-diff.js';
import * as repository from '../infrastructure/git/repository.js';
import { cleanWorktrees } from '../infrastructure/git/cleanup.js';
import type { WorkerWorktree } from '../infrastructure/git/worktrees.js';
import { assertServersReady, listTools } from '../infrastructure/mcp/client.js';
import { runParallelWave } from '../infrastructure/git/parallel-wave.js';
import type { WaveCheckpoint } from '../infrastructure/git/parallel-wave.js';
import { composeBuildContext, composeDiffReviewerContext, composePlanningContext, composeReviewerContext } from './context.js';
import { parseFlags } from './args.js';
import { parseConfigure } from './configure.js';
import { doctor } from './doctor.js';
import { hiddenChecks, providerReadiness } from './readiness.js';
import { headCommit, repositoryRoot } from './git.js';
import { createAdapter } from './providers.js';
import type { AdapterFactory } from './providers.js';
import { z } from 'zod';

const help = `Agentic Flow
  flow doctor
  flow init
  flow configure provider <claude|codex> --executable <path> --config-directory <path> --model <name> [--home <path>]
  flow configure check <check-id> [--timeout <seconds>] -- <executable> [argument...]
  flow configure mcp <server-id> --url <https-url> --purpose <text> [--token-env <NAME>] [--read <tool,tool>] [--write <tool,tool>]
  flow configure readable <absolute-directory>
  flow configure default <fake|claude|codex>
  flow mcp [<https-url> [--token-env <NAME>]]
  flow plan <goal> --id <plan-id> [--provider <fake|claude|codex>] [--mcp <server,server>]
  flow debug <problem> --id <plan-id> [--provider <claude|codex>] [--mcp <server,server>]
  flow refactor <goal> --id <plan-id> [--provider <claude|codex>] [--mcp <server,server>]
  flow review [--provider <claude|codex>] [--base <branch|commit>]
  flow approve <plan-id>
  flow status <plan-id>
  flow usage <plan-id>
  flow attest <plan-id> <check-id> [--task <task-id>] --confirm
  flow build <plan-id> [--provider <fake|claude|codex>] [--parallel 2]
  flow verify <plan-id> [--review [--provider <fake|claude|codex>]]
  flow fix <plan-id> [--provider <claude|codex>]
  flow resume <plan-id> [--provider <fake|claude|codex>] [--parallel 2]
  flow clean [--confirm]
  flow discover
  flow context <plan-id> <task-id>

Doctor explains whether the configured providers can run here; it calls no model.
Agents read only the project, system files and the directories added with \`configure readable\`,
for example a virtual environment that a check uses.
Configure adds one provider or process check and never replaces one; \`configure default\` sets the
provider used when --provider is omitted. While it is fake, --provider is required.
Debug creates a one-task bugfix plan with a regression test; refactor creates at most 4 tasks
that keep behavior. Both need a process check and use the same approve, build and verify steps.
Review reads tracked changes against HEAD, or this branch since --base, and needs no plan.
Fake planning demonstrates validation and approval; it does not implement the goal.
claude and codex run only from providers.<id> in .flow/config.json (changing it invalidates approval).
Real providers need a tested CLI version or later. Before its first use, a newer one must pass a
local check of its sandbox that calls no model.
Mcp lists the tools of a remote MCP server, or checks every enabled server. It calls no tool.
An agent reaches a server only when its approved task names it, and only the tools you allowed;
--mcp also lets the planner use the read tools. Tokens stay in the environment variable you name.
What a write tool changes is outside the repository and Flow cannot undo it.
Attest records that a person completed every item of a manual check's checklist.
Build runs approved tasks sequentially unless --parallel 2 is explicitly set in
an approved maxParallel=2 configuration. Parallel workers use separate worktrees.
Verify needs a built plan and manual attestations at HEAD, re-runs every process check,
optionally reviews the diff read-only, then completes or blocks. Sensitive plans need --review.
Resume tells the agent why its last attempt failed, and lets it continue on the changes a failed
check left behind, as long as nobody edited them.
Fix makes one developer call for the high and critical findings of the last review, inside the
paths the plan already owns, at most maxReviewFixRounds times. Then run verify --review again.
Build, verify, fix and resume exit with 2 when the plan is blocked; any error exits with 1.
Clean lists finished parallel worktrees; --confirm removes those whose commits are on their
branch, with the ignored files listed. Unfinished, changed or unknown worktrees are kept.
Usage lists every recorded provider call; unknown values are null and never estimated.
Discover and context show the project profile and a task's composed prompt; no model is called.
The fake provider refuses workspace-write access, so a CLI build blocks on the first
task. Resume needs a provider only when more build work or a requested review remains.`;

export interface CliDeps { adapter?: AdapterFactory }

export async function runCli(args: readonly string[], cwd: string, deps: CliDeps = {}): Promise<unknown> {
  const [command, ...rest] = args;
  if (!command || command === '--help') {
    if (rest.length) throw new Error('Unexpected arguments');
    return help;
  }
  if (command === 'doctor') {
    if (rest.length) throw new Error('doctor takes no arguments');
    const found = await configuredProviders(cwd, deps);
    return doctor(cwd, undefined, found?.providers ?? null, found?.hidden);
  }
  if (command === 'mcp' && args.length > 1) {
    const usage = 'Usage: flow mcp [<https-url> [--token-env <NAME>]]';
    const flags = parseFlags(rest.slice(1), ['--token-env'], [], usage);
    const url = mcpServerSchema.shape.url.safeParse(rest[0]);
    if (!url.success) throw new Error(`${usage}; the address ${url.error.issues[0]?.message ?? 'is invalid'}`);
    const tokenEnv = mcpServerSchema.shape.tokenEnv.parse(flags.get('--token-env') ?? null);
    try { return { url: url.data, tools: await listTools({ url: url.data, tokenEnv }) }; }
    catch (error) { throw new Error(`The MCP server is not usable: ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (!['init', 'mcp', 'configure', 'clean', 'plan', 'debug', 'refactor', 'review', 'approve', 'status', 'usage', 'attest', 'build', 'verify', 'fix', 'resume', 'discover', 'context'].includes(command)) throw new Error(`Unknown or unavailable command: ${command}`);
  if ((command === 'init' || command === 'discover') && rest.length) throw new Error(`${command} takes no arguments`);
  let id: string | undefined;
  let goal: string | undefined;
  let checkId: string | undefined;
  let taskId: string | null = null;
  let provider: string | undefined;
  let review = false;
  let baseRef: string | undefined;
  let planningServers: string[] = [];
  const mode = command === 'debug' || command === 'refactor' ? command : 'plan';
  let parallel = false;
  const change = command === 'configure' ? parseConfigure(rest) : undefined;
  if (command === 'clean') {
    if (rest.length > 1 || (rest.length === 1 && rest[0] !== '--confirm')) throw new Error('Usage: flow clean [--confirm]');
  } else if (command === 'attest') {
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
  } else if (command === 'build' || command === 'resume' || command === 'fix') {
    const usage = `Usage: flow ${command} <plan-id> [--provider <id>]${command === 'fix' ? '' : ' [--parallel 2]'}`;
    if (rest[0] === undefined) throw new Error(usage);
    id = idSchema.parse(rest[0]);
    const flags = parseFlags(rest.slice(1), command === 'fix' ? ['--provider'] : ['--provider', '--parallel'], [], usage);
    provider = idSchema.optional().parse(flags.get('--provider'));
    parallel = flags.has('--parallel');
    if (parallel && flags.get('--parallel') !== '2') throw new Error(usage);
  } else if (command === 'verify') {
    const usage = 'Usage: flow verify <plan-id> [--review [--provider <id>]]';
    if (rest[0] === undefined) throw new Error(usage);
    const flags = parseFlags(rest.slice(1), ['--provider'], ['--review'], usage);
    review = flags.has('--review');
    provider = idSchema.optional().parse(flags.get('--provider'));
    if (provider !== undefined && !review) throw new Error(usage);
    id = idSchema.parse(rest[0]);
  } else if (command === 'review') {
    const flags = parseFlags(rest, ['--provider', '--base'], [], 'Usage: flow review [--provider <id>] [--base <branch|commit>]');
    provider = idSchema.optional().parse(flags.get('--provider'));
    baseRef = flags.get('--base');
    id = `review-${new Date().toISOString().replace(/[^0-9]/g, '')}`;
  } else if (command === 'plan' || command === 'debug' || command === 'refactor') {
    const usage = `Usage: flow ${command} <${command === 'debug' ? 'problem' : 'goal'}> --id <plan-id> [--provider <id>] [--mcp <server,server>]`;
    goal = rest[0];
    if (goal === undefined || goal.startsWith('--')) throw new Error(usage);
    const flags = parseFlags(rest.slice(1), ['--provider', '--id', '--mcp'], [], usage);
    planningServers = [...new Set(flags.get('--mcp')?.split(',').map(server => idSchema.parse(server)) ?? [])];
    provider = idSchema.optional().parse(flags.get('--provider'));
    if (!flags.has('--id')) throw new Error(usage);
    id = idSchema.parse(flags.get('--id'));
  } else if (command !== 'init' && command !== 'mcp' && command !== 'configure' && command !== 'discover') {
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
  const ready = (config: Config, grants: readonly McpGrant[]) => assertServersReady(grants, server => config.mcp.servers?.[server]?.writeTools ?? []);
  if (command === 'mcp') {
    if (!await store.exists('config.json')) throw new Error('Flow is not initialized; run flow init first');
    const config = await validateConfig(await store.read('config.json'), root);
    return { servers: await Promise.all(config.mcp.enabledServers.map(async server => {
      const { url, tokenEnv, readTools, writeTools } = config.mcp.servers![server]!;
      try { await ready(config, [{ id: server, url, tokenEnv, tools: [...readTools, ...writeTools] }]); }
      catch (error) { return { id: server, url, readTools, writeTools, ready: false, reason: error instanceof Error ? error.message : String(error) }; }
      return { id: server, url, readTools, writeTools, ready: true, reason: null };
    })) };
  }
  // Runs before a paid call, for the servers that unfinished tasks need.
  const serversReady = (state: State, plan: Plan, config: Config) => ready(config, plan.tasks
    .filter(task => state.tasks.find(item => item.id === task.id)?.status !== 'verified').flatMap(task => taskGrants(config, task)));
  const external = (plan: Plan, config: Config) => {
    const writes = externalWrites(plan, config);
    return writes.length === 0 ? {} : { externalWrites: writes };
  };
  if (command === 'discover') {
    // Writes only the disposable discovery cache, inside an initialized .flow.
    if (!await store.exists('config.json')) throw new Error('Flow is not initialized; run flow init first');
    return store.locked(() => discover(root, store));
  }
  if (change !== undefined || command === 'clean') {
    if (!await store.exists('config.json')) throw new Error('Flow is not initialized; run flow init first');
    if (command === 'clean') return store.locked(() => cleanWorktrees(root, lease => isActiveLease(store, lease), rest.length === 1));
    return store.locked(async () => {
      const current = await validateConfig(await store.read('config.json'), root);
      const next = await validateConfig(change!.apply(current), root);
      await store.write('config.json', next);
      return { configured: change!.target, note: 'Plans approved before this change need a new plan id' };
    });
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
  if (command === 'usage') {
    // Read-only, like status, but it also works after the plan or HEAD changed.
    const ledger = await readLedger(store, planId);
    if (ledger.entries.length === 0 && !await store.exists(`plans/${planId}.json`)) throw new Error(`Unknown plan: ${planId}`);
    const config = configSchema.safeParse(await store.read('config.json').catch(() => null));
    return summarizeUsage(ledger, config.success ? config.data.execution.maxAgentCalls : null);
  }
  const failureName = `reports/${planId}-failure.json`;
  // The stored failure counts only for the exact task and attempt that is blocked now.
  const previousAttempt = async (state: State, task: string): Promise<{ failure: TaskFailure; kept: boolean } | undefined> => {
    if (!await store.exists(failureName)) return undefined;
    const failure = taskFailureSchema.parse(await store.read(failureName));
    const progress = state.tasks.find(item => item.id === task);
    if (failure.planId !== planId || failure.taskId !== task || progress?.status !== 'blocked'
      || progress.attempts !== failure.attempt) return undefined;
    const kept = failure.tree !== null && (await repository.changes(root)).length > 0
      && await repository.changesFingerprint(root) === failure.tree;
    return { failure, kept };
  };
  // The last failed check that a later attempt corrected: the reviewer should know what that check demanded.
  const correctedFailure = async (state: State): Promise<TaskFailure | undefined> => {
    if (!await store.exists(failureName)) return undefined;
    const failure = taskFailureSchema.parse(await store.read(failureName));
    const task = state.tasks.find(item => item.id === failure.taskId);
    return failure.planId === planId && failure.check !== null && task?.status === 'verified'
      && task.attempts > failure.attempt ? failure : undefined;
  };
  // An omitted --provider means the configured default. `fake` only demonstrates planning, so it is never implied.
  const chooseProvider = (config: Config): string => {
    if (provider !== undefined) return provider;
    if (config.defaultProvider === 'fake') {
      throw new Error('Pass --provider <id>, or set one with: flow configure default <claude|codex>');
    }
    return config.defaultProvider;
  };
  return store.locked(async () => {
    if (command === 'context') {
      // A preview for a person: no model call, no state change; only the discovery cache may be written.
      const { config, plan, state } = await load();
      const task = plan.tasks.find(item => item.id === taskId);
      if (task === undefined) throw new Error(`Unknown task: ${taskId ?? ''}`);
      return composeBuildContext(root, store, plan, config, task, state, await previousAttempt(state, task.id));
    }
    const head = await headCommit(root);
    const gitPorts = () => ({ head: () => repository.head(root), changes: () => repository.changes(root) });
    const processCheck = async (checkId: string, check: Check, taskId: string | null, commit: string) =>
      (await runCheck({ root, checkId, check, taskId, commit, now: () => new Date().toISOString(), signal: abort.signal })).record;
    const ledgerFor = (config: Config) => new CallLedger(store, planId, config, () => new Date().toISOString());
    const metered = (id: string, config: Config) => ledgerFor(config).meter(adapterFor(deps, id, config), id);
    const verify = async (state: State, plan: Plan, config: Config, resuming: boolean) => {
      const adapter = provider === undefined ? undefined : metered(provider, config);
      if (adapter !== undefined && await ledgerFor(config).spent() >= config.execution.maxAgentCalls) {
        throw new Error(`Agent call limit reached (${config.execution.maxAgentCalls}); the review cannot run`);
      }
      const reportName = `reports/${planId}-review.json`;
      const result = await runVerify(state, plan, config, {
        git: { ...gitPorts(), diff: (base, tip, maxBytes) => repository.diff(root, base, tip, maxBytes) },
        root, runCheck: processCheck, ...(adapter === undefined ? {} : { adapter }),
        composeReview: async (current, diff, truncated) =>
          (await composeReviewerContext(root, store, plan, config, current, diff, truncated, await correctedFailure(current))).prompt,
        saveReport: async entry => { await store.write(reportName, entry); return `.flow/${reportName}`; },
        save: next => saveState(store, planId, next), now: () => new Date().toISOString(), signal: abort.signal,
      }, resuming);
      return {
        status: result.state.status, stop: result.state.stop, evidence: result.state.evidence.length,
        ...(result.review === undefined ? {} : { review: result.review }),
        ...(result.state.stop?.reason === 'decision' && (result.state.reviewFixes ?? 0) < config.execution.maxReviewFixRounds
          ? { next: `flow fix ${planId}` } : {}),
      };
    };
    const stored = async (name: string, parse: (input: unknown) => unknown) => {
      try { return hash(parse(await store.read(name))); } catch { return 'unreadable'; }
    };
    const bindings = async () => ({
      planHash: await stored(`plans/${planId}.json`, input => planSchema.parse(input)),
      configHash: await stored('config.json', input => configSchema.parse(input)),
    });
    const waveName = `waves/${planId}.json`;
    const loadWave = async (): Promise<WaveCheckpoint | null> =>
      await store.exists(waveName) ? await store.read(waveName) as WaveCheckpoint : null;
    const workerPorts = (plan: Plan, config: Config, onFailedCheck: (check: NonNullable<TaskFailure['check']>) => void): BuildPorts => ({
      git: {
        head: () => repository.head(root), branch: () => repository.branch(root),
        changes: () => repository.changes(root),
        commit: (paths, message) => repository.commit(root, paths, message),
      },
      adapter: provider === undefined ? new FakeAdapter([]) : metered(provider, config), root,
      runCheck: async (checkId, check, task, commit) => {
        const { record, stdoutTail, stderrTail } = await runCheck({
          root, checkId, check, taskId: task, commit, now: () => new Date().toISOString(), signal: abort.signal,
        });
        if (record.outcome !== 'pass') onFailedCheck({ id: checkId, stdout: stdoutTail, stderr: stderrTail });
        return record;
      },
      bindings,
      isConfined: file => repository.isCommittable(root, file),
      spentCalls: () => ledgerFor(config).spent(),
      compose: async (task, current) => (await composeBuildContext(root, store, plan, config, task, current)).prompt,
      save: next => saveState(store, planId, next), now: () => new Date().toISOString(), signal: abort.signal,
    });
    const build = async (state: State, plan: Plan, config: Config, resuming: boolean) => {
      if (provider === undefined && state.tasks.some(task => task.status !== 'verified')) {
        throw new Error('Resume needs --provider to continue build tasks');
      }
      if (state.tasks.some(task => task.status !== 'verified')) await repository.assertIdentity(root);
      await serversReady(state, plan, config);
      // Read before the state changes: only the task that is blocked now has a previous attempt.
      const stopped = resuming ? state.stop?.taskId ?? null : null;
      const previous = stopped === null ? undefined : await previousAttempt(state, stopped);
      let failedCheck: TaskFailure['check'] = null;
      const ports = workerPorts(plan, config, result => { failedCheck = result; });
      const final = await runBuild(state, plan, config, {
        ...ports,
        keptFailedChanges: async () => previous?.kept ?? false,
        compose: async (task, current) => (await composeBuildContext(root, store, plan, config, task, current,
          task.id === stopped ? previous : undefined)).prompt,
      }, resuming);
      const taskId = final.stop?.taskId ?? null;
      if (final.stop === null || taskId === null) return { status: final.status, tasks: final.tasks, stop: final.stop };
      const clean = (text: string) => redact(text).text;
      const check = failedCheck as TaskFailure['check'];
      await store.write(failureName, taskFailureSchema.parse({
        schemaVersion: 1, planId, taskId, attempt: final.tasks.find(task => task.id === taskId)?.attempts,
        detail: clean(final.stop.detail).slice(0, 8192),
        check: check === null ? null : { id: check.id, stdout: clean(check.stdout), stderr: clean(check.stderr) },
        tree: check === null || final.stop.reason !== 'blocked' ? null : await repository.changesFingerprint(root),
      }));
      return { status: final.status, tasks: final.tasks, stop: final.stop, failure: `.flow/${failureName}` };
    };
    const fix = async (state: State, plan: Plan, config: Config) => {
      const reportName = `reports/${planId}-review.json`;
      if (state.stop?.reason !== 'decision' || !await store.exists(reportName)) {
        throw new Error(`Nothing to fix: no review with blocking findings stopped this plan (it is ${state.status})`);
      }
      const { report } = z.object({ report: reviewReportSchema }).parse(await store.read(reportName));
      if (report.taskId !== planId) throw new Error('The stored review belongs to another plan');
      fixTask(plan, config, report);
      const chosen = chooseProvider(config);
      await repository.assertIdentity(root);
      provider = chosen;
      const final = await runFix(state, plan, config, report, workerPorts(plan, config, () => {}));
      return {
        status: final.status, stop: final.stop, commit: final.status === 'built' ? final.expectedHead : null,
        ...(final.status === 'built' ? { next: `flow verify ${planId} --review` } : {}),
      };
    };
    const buildParallel = async (state: State, plan: Plan, config: Config) => {
      if (config.execution.maxParallel !== 2) throw new Error('Parallel build needs an approved maxParallel=2 configuration');
      if (state.tasks.some(task => task.status !== 'verified')) await repository.assertIdentity(root);
      await serversReady(state, plan, config);
      let current = state;
      const adapter = provider === undefined ? undefined : metered(provider, config);
      let probed = false;
      const deadline = performance.now() + config.execution.maxRunMinutes * 60_000;
      for (;;) {
        const saved = await loadWave();
        const resumeWave = saved?.planId === planId && saved.baseCommit === current.expectedHead ? saved : undefined;
        if (resumeWave?.status === 'blocked') {
          if (current.status === 'running') {
            current = block(current, plan, { reason: resumeWave.stop?.reason ?? 'blocked', taskId: null,
              detail: resumeWave.stop?.detail ?? 'Parallel wave stopped; inspect retained worktrees' }, new Date().toISOString());
            await saveState(store, planId, current);
          }
          return { status: current.status, tasks: current.tasks, stop: current.stop };
        }
        const mayCall = resumeWave === undefined || resumeWave.status === 'allocating'
          || (resumeWave.status === 'running' && resumeWave.workers.some(worker => worker.status === 'allocated'));
        if (resumeWave === undefined && performance.now() > deadline && current.tasks.some(task => task.status !== 'verified')) {
          throw new Error(`Run time limit reached (${config.execution.maxRunMinutes} min); flow resume --parallel 2 starts a new window`);
        }
        if (mayCall && current.tasks.some(task => task.status !== 'verified')) {
          if (adapter === undefined) throw new Error('Resume needs --provider to continue parallel build tasks');
          if (!probed) {
            const capabilities = await adapter.probe();
            if (!capabilities.workspaceSandbox) throw new Error('Parallel build needs native workspace sandbox readiness');
            probed = true;
          }
        }
        const result = await runParallelWave(current, plan, config, {
          primaryRoot: root, adapterFor: () => adapter ?? new FakeAdapter([]), bindings,
          compose: async (task, checkpoint, workerRoot) =>
            (await composeBuildContext(workerRoot, store, plan, config, task, checkpoint)).prompt,
          spentCalls: () => ledgerFor(config).spent(),
          load: loadWave, save: checkpoint => store.write(waveName, checkpoint),
          saveState: next => saveState(store, planId, next),
          now: () => new Date().toISOString(), signal: abort.signal,
        }, { optIn: true, ...(resumeWave === undefined ? {} : { resume: resumeWave }) });
        current = result.state;
        if (result.checkpoint?.status === 'blocked') {
          current = block(current, plan, { reason: result.checkpoint.stop?.reason ?? 'blocked', taskId: null,
            detail: result.checkpoint.stop?.detail ?? 'Parallel wave stopped; inspect retained worktrees' }, new Date().toISOString());
          await saveState(store, planId, current);
          return { status: current.status, tasks: current.tasks, stop: current.stop };
        }
        if (current.status === 'built') return { status: current.status, tasks: current.tasks, stop: null };
      }
    };
    if (command === 'fix') {
      const { config, plan, state } = await load();
      assertBinding(state, plan, config, head);
      return fix(state, plan, config);
    }
    if (command === 'verify' || command === 'build') {
      const { config, plan, state } = await load();
      assertBinding(state, plan, config, head);
      if (command === 'build' || review) provider = chooseProvider(config);
      if (command === 'verify') return verify(state, plan, config, false);
      const saved = await loadWave();
      if (!parallel && saved?.planId === planId && saved.baseCommit === state.expectedHead) {
        throw new Error('A parallel checkpoint exists at this HEAD; use flow resume --parallel 2');
      }
      return parallel ? buildParallel(state, plan, config) : build(state, plan, config, false);
    }
    if (command === 'resume') {
      const { config, plan } = await load();
      let { state } = await load();
      // Check the approved content before considering a Git reconciliation. Only an
      // exact Flow commit directly after expectedHead can repair the crash window.
      assertBinding(state, plan, config, state.expectedHead);
      const savedWave = await loadWave();
      const activeWave = savedWave?.planId === planId && savedWave.baseCommit === state.expectedHead;
      if (activeWave && !parallel) throw new Error('A parallel checkpoint exists at this HEAD; use flow resume --parallel 2');
      const recovered = activeWave ? state : reconcile(state, plan, await repository.observe(root), new Date().toISOString());
      if (recovered !== state) {
        const task = state.tasks.find(item => item.status === 'built');
        // Without a built task this is a review fix, which may touch every path the plan owns.
        const owned = task === undefined ? plan.tasks.flatMap(item => item.owns) : plan.tasks.find(item => item.id === task.id)?.owns ?? [];
        const paths = await repository.changedPaths(root, state.expectedHead, recovered.expectedHead);
        if (paths.length === 0) throw new Error('Reconciliation commit has no changed paths');
        for (const file of paths) {
          if (!owned.some(entry => file === entry || file.startsWith(`${entry}/`))) {
            throw new Error(`Reconciliation refused an out-of-scope path: ${file}`);
          }
          assertUnprotected(file);
          await confinedPath(root, file);
        }
        await saveState(store, planId, recovered);
        state = recovered;
      }
      if (state.status === 'complete') return { status: 'complete', tasks: state.tasks, stop: null };
      if (state.status === 'verified') {
        state = complete(state, plan, new Date().toISOString());
        await saveState(store, planId, state);
        return { status: state.status, tasks: state.tasks, stop: state.stop };
      }
      if (state.status === 'draft') throw new Error('Approve the plan before resuming');
      const stoppedVerify = state.status === 'blocked' && state.stop?.taskId === null
        && state.tasks.every(task => task.status === 'verified');
      if (state.status === 'built' || state.status === 'verifying' || stoppedVerify) {
        return verify(state, plan, config, true);
      }
      // Verification above stays free of model calls unless --provider asks for a review.
      if (provider === undefined && config.defaultProvider !== 'fake' && state.tasks.some(task => task.status !== 'verified')) {
        provider = config.defaultProvider;
      }
      return parallel ? buildParallel(state, plan, config) : build(state, plan, config, true);
    }
    if (command === 'approve') {
      const { config, plan, state } = await load();
      const approved = approve(state, plan, config, head, new Date().toISOString());
      await saveState(store, planId, approved);
      return { ...approved, ...external(plan, config) };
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
    if (command === 'review') {
      const adapter = metered(chooseProvider(config), config);
      const diff = await readReviewDiff(root, baseRef, reviewDiffLimit);
      const { source, base, files, excluded, untracked, truncated } = diff;
      if (files.length === 0) {
        throw new Error(`Nothing to review: no reviewable tracked changes${excluded.length + untracked.length > 0
          ? ` (${excluded.length} protected, ${untracked.length} untracked file(s) skipped)` : ''}`);
      }
      const before = hash({ diff, changes: await repository.changes(root) });
      const { prompt } = await composeDiffReviewerContext(root, store, config, planId, diff);
      const answer = await callReviewer(adapter, config, planId, root, prompt, abort.signal);
      if (answer.error !== undefined) throw new Error(answer.error);
      const after = hash({ diff: await readReviewDiff(root, baseRef, reviewDiffLimit), changes: await repository.changes(root) });
      if (after !== before) throw new Error('The repository changed during the review; no report was stored');
      const { report, usage } = answer;
      const name = `reports/${planId}.json`;
      const scope = { source, base, head: diff.head, files, excluded, untracked, truncated };
      await store.write(name, { scope, report, usage });
      return {
        id: planId, ...scope, counts: answer.findings, blocking: report.findings.some(isBlocking),
        findings: report.findings, report: `.flow/${name}`, usage,
      };
    }
    if (await store.exists(`plans/${planId}.json`) || await store.exists(`state/${planId}.json`)) {
      throw new Error('Plan id already exists; use a new id');
    }
    const chosen = chooseProvider(config);
    if (mode !== 'plan') {
      if (chosen === 'fake' && deps.adapter === undefined) throw new Error(`flow ${mode} needs a real provider; the fake one only demonstrates planning`);
      assertShortcutReady(mode, config);
    }
    if (chosen !== 'fake' || deps.adapter !== undefined) {
      // Flow owns schemaVersion, id and baseCommit: they are overwritten below, before validation,
      // so a model can neither pick another plan id nor claim another base.
      const adapter = metered(chosen, config);
      const mcpServers = plannerGrants(config, planningServers);
      await ready(config, mcpServers);
      const context = await composePlanningContext(root, store, config, goal ?? '', planId, head, mode, planningServers);
      const result = await executeValidated(adapter, {
        runId: planId, taskId: 'plan', role: 'planner', tier: config.routing.planner, cwd: root, prompt: context.prompt,
        outputSchema: planOutputSchema(config), access: 'read-only',
        timeoutMs: config.execution.taskTimeoutMinutes * 60_000, mcpServers,
      }, planSchema, abort.signal);
      if (result.status !== 'ok') throw new Error(`Planner failed: ${result.status} (${result.errorCode ?? 'no error code'})`);
      const proposed = planSchema.parse(result.output);
      // Models often write a directory as `tests/`. Only that spelling is normalized; all path policy still applies.
      const trim = (paths: string[]) => paths.map(file => file.replace(/([^/])\/$/, '$1'));
      const tasks = proposed.tasks.map(task => ({ ...task, owns: trim(task.owns), readFirst: trim(task.readFirst) }));
      const plan = await validatePlan({ ...proposed, tasks, schemaVersion: 2, id: planId, baseCommit: head }, config, root);
      if (mode !== 'plan') assertShortcutPlan(mode, plan, config);
      const state = draftState(plan, config, new Date().toISOString());
      await store.write(`plans/${planId}.json`, plan);
      await saveState(store, planId, state);
      return {
        plan, state, ...external(plan, config), usage: result.usage,
        context: { estimatedTokens: context.estimatedTokens, omitted: context.omitted, overBudget: context.overBudget },
      };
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
      cwd: root, prompt: goal ?? '', outputSchema: z.toJSONSchema(planSchema, { target: 'draft-7' }),
      access: 'read-only', timeoutMs: 1000, mcpServers: [],
    }, planSchema, new AbortController().signal);
    if (result.status !== 'ok') throw new Error(`Fake provider failed: ${result.errorCode ?? result.status}`);
    const plan = await validatePlan(result.output, config, root);
    const state = draftState(plan, config, new Date().toISOString());
    await store.write(`plans/${planId}.json`, plan);
    await saveState(store, planId, state);
    return { demonstration: true, plan, state, usage: result.usage };
  });
}

// A wave still needs its worktrees until its result is in the plan state. Anything unreadable counts as active.
async function isActiveLease(store: JsonStore, lease: WorkerWorktree): Promise<boolean> {
  const name = `waves/${lease.runId}.json`;
  if (!await store.exists(name)) return false;
  try {
    const wave = await store.read(name) as WaveCheckpoint;
    const leases = [...wave.workers.map(worker => worker.lease), ...(wave.integration === null ? [] : [wave.integration.lease])];
    if (!leases.some(item => item.leaseDir === lease.leaseDir)) return wave.status !== 'complete';
    return wave.status !== 'complete' || parseState(await store.read(`state/${lease.runId}.json`)).expectedHead === wave.baseCommit;
  } catch { return true; }
}

async function configuredProviders(cwd: string, deps: CliDeps) {
  const root = await repositoryRoot(cwd).catch(() => null);
  if (root === null) return null;
  const store = new JsonStore(root);
  if (!await store.exists('config.json')) return null;
  const config = await validateConfig(await store.read('config.json'), root);
  return { providers: await providerReadiness(root, config, id => adapterFor(deps, id, config)), hidden: hiddenChecks(config) };
}

function adapterFor(deps: CliDeps, id: string, config: Config) {
  return deps.adapter === undefined ? createAdapter(id, config) : deps.adapter(id, config);
}
