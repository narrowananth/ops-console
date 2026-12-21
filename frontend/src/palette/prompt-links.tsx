import type { Repo } from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useRepos } from '../lib/queries';
import { readStored, setStored } from '../lib/remember';
import { sessionDraftKey } from '../workspace/links';
import { useSessionNavigation } from '../workspace/session-navigation';
import { showPaletteNotice } from './palette-notice';

/** The longest prompt a link carries, as t3code. */
export const PROMPT_LINK_MAX = 8000;
/** What the New Session form starts in, as it stores the choice. */
const NEW_REPO_KEY = 'workspace.new-repo';
const NO_REPO = 'none';

/** Zero-width characters and Unicode tags: invisible, so a link could hide words in them. */
const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿]|\uDB40[\uDC00-\uDC7F]/g;

/** A link's prompt without its invisible characters, cut to the limit, and whether any were taken out. */
export function cleanPrompt(raw: string): { text: string; stripped: boolean } {
  const text = raw.replace(INVISIBLE, '');
  return { text: text.slice(0, PROMPT_LINK_MAX), stripped: text.length !== raw.length };
}

/** A link that opens a Session with its message box holding `prompt`. It never sends. */
export function sessionPromptLink(sessionId: string, prompt: string): string {
  const params = new URLSearchParams({ session: sessionId, prompt: prompt.slice(0, PROMPT_LINK_MAX) });
  return `${window.location.origin}/sessions?${params}`;
}

/** A link that opens the New Session form in the Repo `owner/name` names, with the model, and the prompt to send. */
export function newSessionPromptLink(prompt: string, repo: string | null, model: string | null): string {
  const params = new URLSearchParams({ new: '1', prompt: prompt.slice(0, PROMPT_LINK_MAX) });
  if (repo) params.set('repo', repo);
  if (model) params.set('model', model);
  return `${window.location.origin}/sessions?${params}`;
}

/** The prompt and model a link asked for, kept until the New Session form makes the Session. */
let pending: { prompt: string; model: string | null } | null = null;

/** Hands a new Session the prompt and model of the link that opened the form; called once it exists. */
export function takePendingPrompt(): { prompt: string; model: string | null } | null {
  const taken = pending;
  pending = null;
  return taken;
}

const repoOf = (repos: readonly Repo[], wanted: string): Repo | undefined => {
  const name = wanted
    .trim()
    .replace(/\.git$/, '')
    .replace(/^https?:\/\/[^/]+\//, '')
    .toLowerCase();
  return (
    repos.find((repo) => repo.remote_slug?.toLowerCase() === name) ??
    repos.find((repo) => repo.name.toLowerCase() === name)
  );
};

/**
 * Opens what a prompt link asks for, on the Sessions page. With `session`, its message box gets the prompt, asking
 * first when it holds a draft. With `new`, the New Session form opens in the Repo `repo` names, and the Session it
 * makes gets the prompt and the model. A link never sends, and never changes an Access mode or a branch.
 */
export function usePromptLinks(): JSX.Element | null {
  const [params, setParams] = useSearchParams();
  const repos = useRepos();
  const requestNew = useSessionNavigation((state) => state.requestNew);
  const [replacing, setReplacing] = useState<{ session: string; text: string } | null>(null);
  const raw = params.get('prompt');
  const session = params.get('session');
  const fresh = params.get('new');
  const repoParam = params.get('repo');
  const model = params.get('model');
  const reposReady = repos.data !== undefined;

  useEffect(() => {
    if (raw === null) return;
    if (fresh !== null && !reposReady) return;
    const { text, stripped } = cleanPrompt(raw);
    setParams(
      (now) => {
        const out = new URLSearchParams(now);
        for (const name of ['prompt', 'new', 'repo', 'model']) out.delete(name);
        return out;
      },
      { replace: true },
    );
    if (stripped) showPaletteNotice('The link held hidden characters. They were taken out of the prompt.');
    if (session !== null && fresh === null) {
      const draft = readStored(sessionDraftKey(session), z.string(), '');
      if (draft.trim() === '' || draft === text) setStored(sessionDraftKey(session), z.string(), '', text);
      else setReplacing({ session, text });
      return;
    }
    const target = repoParam ? repoOf(repos.data?.data ?? [], repoParam) : undefined;
    if (repoParam && !target) showPaletteNotice(`No imported Repo is ${repoParam}. The form starts with no Repo.`);
    setStored(NEW_REPO_KEY, z.string(), '', target?.id ?? NO_REPO);
    pending = { prompt: text, model };
    requestNew();
  }, [raw, session, fresh, repoParam, model, reposReady, repos.data, requestNew, setParams]);

  if (replacing === null) return null;
  return (
    <ConfirmDialog
      title="Replace the draft?"
      action="Replace"
      onConfirm={() => {
        setStored(sessionDraftKey(replacing.session), z.string(), '', replacing.text);
        setReplacing(null);
      }}
      onCancel={() => setReplacing(null)}
    >
      This Session's message box holds text you have not sent. The link's prompt takes its place.
    </ConfirmDialog>
  );
}
