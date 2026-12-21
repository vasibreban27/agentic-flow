import { z } from 'zod';
import type { ProviderAdapter } from '../contracts/adapter.js';
import { executeValidated } from '../contracts/execute.js';
import { reviewReportSchema } from '../contracts/schemas.js';
import type { Config, Usage } from '../contracts/schemas.js';

export type ReviewReport = z.infer<typeof reviewReportSchema>;
export type Severity = ReviewReport['findings'][number]['severity'];

export const reviewDiffLimit = 256 * 1024;

export const isBlocking = (finding: ReviewReport['findings'][number]): boolean =>
  finding.severity === 'high' || finding.severity === 'critical';

export type ReviewAnswer =
  | { error: string; report?: never }
  | { error?: never; report: ReviewReport; findings: Record<Severity, number>; usage: Usage };

// One read-only reviewer call, validated and bound to the id it was asked about.
export async function callReviewer(
  adapter: ProviderAdapter, config: Config, id: string, root: string, prompt: string, signal: AbortSignal,
): Promise<ReviewAnswer> {
  const result = await executeValidated(adapter, {
    runId: id, taskId: 'review', role: 'reviewer', tier: config.routing.reviewer, cwd: root, prompt,
    outputSchema: z.toJSONSchema(reviewReportSchema, { target: 'draft-7' }) as Record<string, unknown>, access: 'read-only',
    timeoutMs: config.execution.taskTimeoutMinutes * 60_000, allowedMcpServers: [],
  }, reviewReportSchema, signal);
  if (result.status !== 'ok') return { error: `Reviewer call ${result.status}${result.errorCode ? ` (${result.errorCode})` : ''}` };
  const report = reviewReportSchema.parse(result.output);
  if (report.taskId !== id) return { error: `Review report is for ${report.taskId}, expected ${id}` };
  const findings: Record<Severity, number> = { low: 0, medium: 0, high: 0, critical: 0 };
  for (const finding of report.findings) findings[finding.severity] += 1;
  return { report, findings, usage: result.usage };
}
