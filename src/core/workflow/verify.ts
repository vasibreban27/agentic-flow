import { z } from 'zod';
import type { ProviderAdapter } from '../contracts/adapter.js';
import { executeValidated } from '../contracts/execute.js';
import { reviewReportSchema } from '../contracts/schemas.js';
import type { Check, Config, Plan, State, StopReason, Usage, evidenceRecordSchema } from '../contracts/schemas.js';
import { findAttestation } from '../state/evidence.js';
import { block, complete, resumeVerify, startVerify, verifyPassed } from './transitions.js';

type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;
type ReviewReport = z.infer<typeof reviewReportSchema>;
type Severity = ReviewReport['findings'][number]['severity'];

export const reviewDiffLimit = 256 * 1024;

export interface VerifyPorts {
  git: {
    head(): Promise<string>;
    changes(): Promise<string[]>;
    diff(base: string, head: string, maxBytes: number): Promise<{ text: string; truncated: boolean }>;
  };
  root: string;
  runCheck(checkId: string, check: Check, taskId: string | null, commit: string): Promise<EvidenceRecord>;
  // Present exactly when a review was requested (`flow verify --review`).
  adapter?: ProviderAdapter;
  // Builds the reviewer prompt from the state (plan evidence so far), the capped diff and its truncation flag.
  composeReview(state: State, diff: string, truncated: boolean): Promise<string>;
  // Stores the validated report with its usage and returns the location.
  saveReport(entry: { report: ReviewReport; usage: Usage }): Promise<string>;
  save(state: State): Promise<void>;
  now(): string;
  signal: AbortSignal;
}
export interface VerifyResult {
  state: State;
  review?: { findings: Record<Severity, number>; report: string };
}

const detailLimit = 8192;
function cap(text: string): string {
  return text.length > detailLimit ? `${text.slice(0, detailLimit - 3)}...` : text;
}
function checkOf(config: Config, id: string): Check {
  const check = Object.hasOwn(config.checks, id) ? config.checks[id] : undefined;
  if (check === undefined) throw new Error(`Unknown check: ${id}`);
  return check;
}
const isProcess = (check: Check): boolean => 'executable' in check;

async function assertPreconditions(state: State, plan: Plan, config: Config, ports: VerifyPorts, resume: boolean): Promise<string> {
  const stopped = resume && state.status === 'blocked' && state.stop?.reason === 'blocked'
    && state.stop.taskId === null && state.tasks.every(task => task.status === 'verified');
  if (state.status !== 'built' && !(resume && state.status === 'verifying') && !stopped) {
    throw new Error(`Verify starts only from a built plan (plan is ${state.status})`);
  }
  const head = await ports.git.head();
  if (head !== state.expectedHead) throw new Error('HEAD does not match the commit Flow expects; run reconciliation');
  const dirty = await ports.git.changes();
  if (dirty.length > 0) throw new Error(`Verify needs a clean working tree; found ${dirty.length} changed path(s)`);
  const missing: string[] = [];
  for (const task of plan.tasks) {
    for (const checkId of task.checks) {
      if (isProcess(checkOf(config, checkId))) continue;
      if (findAttestation(state, checkId, task.id, head) === undefined && findAttestation(state, checkId, null, head) === undefined) {
        missing.push(`${checkId}/${task.id}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing manual attestations at HEAD: ${missing.join(', ')}; run flow attest <plan-id> <check-id> --confirm for each`);
  }
  const sensitive = plan.tasks.filter(task => task.risk === 'sensitive');
  if (sensitive.length > 0 && ports.adapter === undefined) {
    throw new Error(`Sensitive task(s) ${sensitive.map(task => task.id).join(', ')} need a review; run flow verify with --review --provider <id>`);
  }
  return head;
}

export async function runVerify(state: State, plan: Plan, config: Config, ports: VerifyPorts, resume = false): Promise<VerifyResult> {
  const head = await assertPreconditions(state, plan, config, ports, resume);
  let current = state;
  if (current.status === 'built') {
    current = startVerify(current, plan, ports.now());
    await ports.save(current);
  } else if (current.status === 'blocked') {
    current = resumeVerify(current, plan, ports.now());
    await ports.save(current);
  }

  const stop = async (reason: StopReason, detail: string, review?: VerifyResult['review']): Promise<VerifyResult> => {
    current = block(current, plan, { reason, taskId: null, detail: cap(detail) }, ports.now());
    await ports.save(current);
    return review === undefined ? { state: current } : { state: current, review };
  };
  const append = async (record: EvidenceRecord): Promise<void> => {
    current = { ...current, evidence: [...current.evidence, record] };
    await ports.save(current);
  };
  const unchanged = async (): Promise<string | null> => {
    const moved = await ports.git.head() !== head;
    const dirty = await ports.git.changes();
    if (!moved && dirty.length === 0) return null;
    return `verify changed the working tree${moved ? ' (HEAD moved)' : ''}${dirty.length > 0 ? `: ${dirty.join(', ')}` : ''}`;
  };

  // 1. Manual evidence from the attestations checked above.
  for (const task of plan.tasks) {
    for (const checkId of task.checks) {
      if (isProcess(checkOf(config, checkId))) continue;
      if (current.evidence.some(record => record.checkId === checkId && record.taskId === task.id
        && record.commit === head && record.type === 'manual' && record.outcome === 'pass')) continue;
      await append({
        checkId, taskId: task.id, type: 'manual', outcome: 'pass', exitCode: null, metricValue: null,
        commit: head, recordedAt: ports.now(),
      });
    }
  }

  // 2. Every distinct process check, once, at HEAD, with no task attached.
  const seen = new Set<string>();
  for (const task of plan.tasks) {
    for (const checkId of task.checks) {
      const check = checkOf(config, checkId);
      if (!isProcess(check) || seen.has(checkId)) continue;
      seen.add(checkId);
      if (current.evidence.some(record => record.checkId === checkId && record.taskId === null
        && record.commit === head && record.outcome === 'pass')) continue;
      const record = await ports.runCheck(checkId, check, null, head);
      await append(record);
      if (record.outcome !== 'pass') return stop('blocked', `Final check ${checkId} ${record.outcome}`);
    }
  }
  const afterChecks = await unchanged();
  if (afterChecks !== null) return stop('scope', afterChecks);

  // 3. Optional read-only review of the whole plan diff.
  let review: VerifyResult['review'];
  if (ports.adapter !== undefined) {
    const { text, truncated } = await ports.git.diff(plan.baseCommit, head, reviewDiffLimit);
    const result = await executeValidated(ports.adapter, {
      runId: plan.id, taskId: 'review', role: 'reviewer', tier: config.routing.reviewer, cwd: ports.root,
      prompt: await ports.composeReview(current, text, truncated),
      outputSchema: z.toJSONSchema(reviewReportSchema, { target: 'draft-7' }) as Record<string, unknown>, access: 'read-only',
      timeoutMs: config.execution.taskTimeoutMinutes * 60_000, allowedMcpServers: [],
    }, reviewReportSchema, ports.signal);
    if (result.status !== 'ok') {
      return stop('blocked', `Reviewer call ${result.status}${result.errorCode ? ` (${result.errorCode})` : ''}`);
    }
    const report = reviewReportSchema.parse(result.output);
    if (report.taskId !== plan.id) return stop('blocked', `Review report is for ${report.taskId}, expected ${plan.id}`);
    const findings: Record<Severity, number> = { low: 0, medium: 0, high: 0, critical: 0 };
    for (const finding of report.findings) findings[finding.severity] += 1;
    review = { findings, report: await ports.saveReport({ report, usage: result.usage }) };
    const afterReview = await unchanged();
    if (afterReview !== null) return stop('scope', afterReview, review);
    const blocking = report.findings.filter(finding => finding.severity === 'high' || finding.severity === 'critical');
    if (blocking.length > 0) {
      const listed = blocking.map(finding => `${finding.severity} ${finding.file}: ${finding.reason.replace(/\s+/g, ' ')}`).join('; ');
      return stop('decision', `Review found ${blocking.length} blocking finding(s): ${listed}`, review);
    }
  }

  // 4. Lower severities stay in the report as follow-ups and do not block.
  current = verifyPassed(current, plan, ports.now());
  await ports.save(current);
  current = complete(current, plan, ports.now());
  await ports.save(current);
  return review === undefined ? { state: current } : { state: current, review };
}
