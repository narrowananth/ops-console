import { z } from 'zod';

/**
 * What the operator typed and has not sent, by the key the page stores it under. These parts belong to a Session, whose
 * id follows the name.
 */
const SESSION_DRAFT =
  /^workspace\.(?:draft\.session|draft-parts|attachments|element-picks|cites|review-comments|edit|edit-attachments|edit-picks|queued-edit|queued-edit-attachments|queued-edit-picks|question|question-files|commit-message|pull-request|cite-comment|line-comment|plan)\.([^.]+)/;

/** Comments, replies and comment edits written on a pull request, with whether their box is open. */
const PULL_REQUEST_DRAFT = /^workspace\.(?:draft|pr-pending|pr-drafting|replying|editing)\.[^.]*#\d/;

/** The Session whose draft a key holds, or null for any other key. */
export const sessionOfDraft = (key: string): string | null => SESSION_DRAFT.exec(key)?.[1] ?? null;

/** Whether the daemon keeps the value under `key`, so every window and browser shows the same draft. */
export const isDraftKey = (key: string): boolean => SESSION_DRAFT.test(key) || PULL_REQUEST_DRAFT.test(key);

export const draftSchema = z.object({
  key: z.string().min(1).max(500).refine(isDraftKey, 'not the key of a draft'),
  /** What the page stores under the key; null once sent or cleared. */
  value: z.unknown(),
  /** When the operator last changed it, by the browser's clock: the newer change wins. */
  changed_at: z.iso.datetime(),
});
export type Draft = z.infer<typeof draftSchema>;

/** `saved` is false when a newer change is kept already, or the Session is gone. */
export const draftSavedSchema = z.object({ saved: z.boolean() });
export type DraftSaved = z.infer<typeof draftSavedSchema>;
