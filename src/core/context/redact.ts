export const redacted = '[REDACTED]';

const whole: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{8,}/gi,
];
// The key part is kept so the reader still sees which setting was blanked.
const assignment = /([A-Za-z0-9_-]*(?:password|passwd|secret|token|api[_-]?key)[A-Za-z0-9_-]*["']?[ \t]*[:=][ \t]*)("[^"\n]*"|'[^'\n]*'|[^\s"',;]+)/gi;

// Best-effort pattern redaction; it is not a guarantee that no secret remains.
export function redact(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const pattern of whole) {
    out = out.replace(pattern, () => { count += 1; return redacted; });
  }
  out = out.replace(assignment, (match, key: string, value: string) => {
    if (value === redacted || value === `"${redacted}"` || value === `'${redacted}'`) return match;
    count += 1;
    return `${key}${redacted}`;
  });
  return { text: out, count };
}
