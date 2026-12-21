/**
 * An answer typed into the question panel that an option then replaced is the operator's own text: it goes into the
 * Session's message box instead of vanishing (t3code's `carryDisplacedCustomAnswerIntoPrompt`).
 */
const SEPARATOR = '\n\n';

export function carryDisplacedAnswer(prompt: string, typed: string | undefined): string {
  const displaced = typed?.trim() ?? '';
  if (displaced.length === 0) return prompt;
  if (prompt.trim().length === 0) return displaced;
  return `${prompt.trimEnd()}${SEPARATOR}${displaced}`;
}

/**
 * Takes set-aside text back out of the message box once it is the answer again. `later` is what was set aside after
 * it, in order: together they locate this copy, so the same words elsewhere in the draft are never the ones removed.
 * A draft the operator edited past them is left as it is.
 */
export function withdrawDisplacedAnswer(prompt: string, displaced: string, later: readonly string[] = []): string {
  const text = displaced.trim();
  if (text.length === 0) return prompt;
  const after = later.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  const suffix = [text, ...after].join(SEPARATOR);
  if (!prompt.endsWith(suffix)) return prompt;
  const before = prompt.slice(0, prompt.length - suffix.length);
  const rest = after.join(SEPARATOR);
  if (before.length === 0) return rest;
  if (!before.endsWith(SEPARATOR)) return prompt;
  return rest.length === 0 ? before.slice(0, -SEPARATOR.length) : before + rest;
}
