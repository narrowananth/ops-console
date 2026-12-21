import { z } from 'zod';
import { setStored, useStored } from '../lib/remember';

/**
 * A comment on lines of a diff, waiting in the composer as a chip until the message goes (T3 Code's review comments).
 * Comments on any number of files and diffs batch into one message. A Quote is a comment with no words: the lines go
 * to the agent as they are.
 */
export const reviewCommentSchema = z.object({
  id: z.string(),
  /** Which diff it was made on: `branch`, `uncommitted`, `commit:<sha>` or `turn:<n>`; comments show only there. */
  section: z.string(),
  /** That diff's name for the agent: Changes, Uncommitted, Turn 2, a commit's subject. */
  sectionTitle: z.string(),
  file: z.string(),
  /** `+12 to +15`, `7`: the lines, as the diff numbers them. */
  rangeLabel: z.string(),
  /** The new-side line the comment shows under in the diff, or the old side's for removed lines. */
  anchor: z.object({ side: z.enum(['old', 'new']), line: z.number().int() }),
  text: z.string(),
  /** The lines quoted, one per line with its sign. */
  excerpt: z.string(),
});
export type ReviewComment = z.infer<typeof reviewCommentSchema>;

const NONE: ReviewComment[] = [];
const listSchema = z.array(reviewCommentSchema);
const keyOf = (sessionId: string) => `workspace.review-comments.${sessionId}`;

/** The Session's comments waiting to go, kept with its draft through page switches and reloads. */
export function useReviewComments(sessionId: string): [ReviewComment[], (next: ReviewComment[]) => void] {
  return useStored(keyOf(sessionId), listSchema, NONE);
}

export function addReviewComment(sessionId: string, comment: ReviewComment): void {
  setStored(keyOf(sessionId), listSchema, NONE, (now) => [...now, comment]);
}

export function removeReviewComment(sessionId: string, id: string): void {
  setStored(keyOf(sessionId), listSchema, NONE, (now) => now.filter((one) => one.id !== id));
}

export function clearReviewComments(sessionId: string): void {
  setStored(keyOf(sessionId), listSchema, NONE, NONE);
}

const attribute = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('\n', ' ');

/** A fence longer than any run of backticks inside, so quoted code cannot close it. */
function fenced(language: string, body: string): string {
  const longest = Math.max(0, ...Array.from(body.matchAll(/`+/g), (match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`${fence}${language}`, body.trimEnd(), fence].join('\n');
}

/** The `<review_comment>` blocks the agent reads, T3 Code's format, after the operator's words. */
export function withReviewComments(text: string, comments: ReviewComment[]): string {
  if (comments.length === 0) return text;
  const blocks = comments.map((comment) =>
    [
      `<review_comment sectionTitle="${attribute(comment.sectionTitle)}" filePath="${attribute(comment.file)}" rangeLabel="${attribute(comment.rangeLabel)}">`,
      ...(comment.text.trim() ? [comment.text.trim()] : []),
      fenced('diff', comment.excerpt),
      '</review_comment>',
    ].join('\n'),
  );
  return [text.trim(), ...blocks].filter(Boolean).join('\n\n');
}

/** A chip's name for a comment: the file's name and its lines. */
export function reviewCommentLabel(comment: ReviewComment): string {
  return `${comment.file.slice(comment.file.lastIndexOf('/') + 1)} ${comment.rangeLabel}`;
}
