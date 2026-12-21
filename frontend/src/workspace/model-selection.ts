import { type Session, SessionKind } from '@ops-console/shared';
import { z } from 'zod';
import { setStored, useStored } from '../lib/remember';

/** Where a Session's composer keeps the models a first message goes to, when more than one. */
const keyOf = (sessionId: string) => `workspace.models.${sessionId}`;
const schema = z.array(z.string()).nullable();

/**
 * A first message can go to several models only from a new Repo Session (t3code: a new thread in a Git project): each
 * model gets a Session and a worktree of its own.
 */
export const takesSeveralModels = (session: Session) =>
  session.kind === SessionKind.Repo && session.agent === null && session.pr_action === null;

/** The models picked with Shift for the Session's first message; null while one model is picked. */
export function useModelSelection(sessionId: string): [string[] | null, (next: string[] | null) => void] {
  return useStored(keyOf(sessionId), schema, null);
}

export const setModelSelection = (sessionId: string, next: string[] | null) =>
  setStored(keyOf(sessionId), schema, null, next);

/**
 * Shift on a model adds it to the picked ones, or takes it out (t3code `toggleModel`). Two or more stay a selection;
 * one left is the Session's model again.
 */
export function toggleModel(
  current: string[] | null,
  sessionModel: string,
  model: string,
): { selection: string[] | null; single: string | null } {
  const now = current ?? [sessionModel];
  const next = now.includes(model) ? now.filter((one) => one !== model) : [...now, model];
  if (next.length > 1) return { selection: next, single: null };
  return { selection: null, single: next[0] ?? sessionModel };
}
