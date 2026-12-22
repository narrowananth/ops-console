/**
 * Pasted secrets (t3code's pasted-key chips, the Ops Console way): a key, token or password pasted into the composer
 * is kept by the daemon for the Session, and the message carries its Secret placeholder, drawn as a masked chip. The
 * value stays in this page's memory only, for Paste as is; it never reaches the stored draft or the undo history.
 */

/** A secret found in pasted text: where it sits and what it looks like. */
export type FoundSecret = { start: number; end: number; kind: string };

const PATTERNS: { kind: string; pattern: RegExp; group?: number }[] = [
  {
    kind: 'Private key',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { kind: 'AWS access key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { kind: 'GitLab token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: 'Stripe key', pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { kind: 'API key', pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'npm token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: 'Token', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  // The password of a connection string: `postgres://user:password@host`.
  { kind: 'Password', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]{3,})@/g, group: 1 },
];

/** The secrets in `text`, in order, none overlapping. */
export function findSecrets(text: string): FoundSecret[] {
  const found: FoundSecret[] = [];
  for (const { kind, pattern, group } of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const whole = match.index ?? 0;
      const part = group === undefined ? match[0] : (match[group] ?? '');
      // The group ends the match but for its `@`.
      const start = group === undefined ? whole : whole + match[0].length - 1 - part.length;
      const end = start + part.length;
      if (found.some((one) => start < one.end && end > one.start)) continue;
      found.push({ start, end, kind });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** A Secret placeholder as the message carries it. */
export const SECRET_PLACEHOLDER = /\{\{secret:\d+\}\}/;

/** What this page knows of each placeholder it made, by Session: the kind, and the value for Paste as is. */
const known = new Map<string, { kind: string; value: string }>();
const keyOf = (sessionId: string, placeholder: string) => `${sessionId}\u0000${placeholder}`;

export function rememberPasted(sessionId: string, placeholder: string, kind: string, value: string): void {
  known.set(keyOf(sessionId, placeholder), { kind, value });
}

/** The kind and value of a placeholder this page made; null after a reload or for one from elsewhere. */
export const pastedSecret = (sessionId: string, placeholder: string) =>
  known.get(keyOf(sessionId, placeholder)) ?? null;

/** The kind a chip names for a placeholder, from any Session this page pasted it in. */
export function pastedKind(placeholder: string): string | null {
  for (const [key, value] of known) if (key.endsWith(`\u0000${placeholder}`)) return value.kind;
  return null;
}

/**
 * `text` with each secret in it swapped for the placeholder `keep` returns for it. `keep` is the daemon's
 * `POST /sessions/:id/pasted-secrets`.
 */
export async function maskPasted(
  sessionId: string,
  text: string,
  found: FoundSecret[],
  keep: (value: string) => Promise<string>,
): Promise<string> {
  let out = '';
  let at = 0;
  for (const secret of found) {
    const value = text.slice(secret.start, secret.end);
    const placeholder = await keep(value);
    rememberPasted(sessionId, placeholder, secret.kind, value);
    out += text.slice(at, secret.start) + placeholder;
    at = secret.end;
  }
  return out + text.slice(at);
}
