import type { Repo } from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useRepos } from '../lib/queries';
import { readStored, setStored } from '../lib/remember';
import { sessionDraftKey } from '../workspace/links';
import { chipsIn } from '../workspace/mentions';
import { useSessionNavigation } from '../workspace/session-navigation';
import { showPaletteNotice } from './palette-notice';

/** The longest prompt a link carries, as t3code. */
export const PROMPT_LINK_MAX = 8000;
/** What the New Session form starts in, as it stores the choice. */
const NEW_REPO_KEY = 'workspace.new-repo';
const NO_REPO = 'none';

const EMOJI = String.raw`\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|[\uFE0E\uFE0F])?`;
/** The scripts whose letters take a joiner or a selector that changes how a word is written. */
const JOINING = 'Arab Syrc Mand Nkoo Mong Deva Beng Guru Gujr Orya Taml Telu Knda Mlym Sinh Tibt Khmr Mymr'
  .split(' ')
  .map((script) => String.raw`\p{Script=${script}}`)
  .join('');
/** Invisible characters that shape what the operator sees: one selector on an emoji, one joiner after a letter. */
const DRAWN = [
  // The flags of England, Scotland and Wales, spelled in tag characters.
  String.raw`\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}`,
  String.raw`${EMOJI}(?:\u200D${EMOJI})*`,
  String.raw`[0-9#*]\uFE0F\u20E3`,
  String.raw`(?!\p{Default_Ignorable_Code_Point})[${JOINING}](?:\u200C|\u200D|[\u180B-\u180D\u180F])`,
].join('|');
/**
 * What the message box draws as nothing: format characters, variation selectors, tags and control characters. A link
 * could hide words in them.
 */
const INVISIBLE = String.raw`(?![\t\n\r])[\p{Default_Ignorable_Code_Point}\p{Cc}\u070F]`;
const DRAWN_OR_INVISIBLE = new RegExp(`(${DRAWN})|${INVISIBLE}`, 'gu');

/** A link's prompt without its invisible characters, cut to the limit, and whether any were taken out. */
export function cleanPrompt(raw: string): { text: string; stripped: boolean } {
  const text = raw.replace(DRAWN_OR_INVISIBLE, (_, drawn?: string) => drawn ?? '');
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

/** A link's prompt waiting for the operator's word, and what puts it in the message box. */
type Asking = { text: string; stripped: boolean; replaces: boolean; put: () => void };

/**
 * Opens what a prompt link asks for, on the Sessions page. With `session`, its message box gets the prompt. With `new`,
 * the New Session form opens in the Repo `repo` names, and the Session it makes gets the prompt and the model. A prompt
 * that would replace a draft, or that holds a chip, shows whole as text first: a chip hides part of what it stands for.
 * A link never sends, and never changes an Access mode or a branch.
 */
export function usePromptLinks(): JSX.Element | null {
  const [params, setParams] = useSearchParams();
  const repos = useRepos();
  const requestNew = useSessionNavigation((state) => state.requestNew);
  const [asking, setAsking] = useState<Asking | null>(null);
  const raw = params.get('prompt');
  const session = params.get('session');
  const fresh = params.get('new');
  const repoParam = params.get('repo');
  const model = params.get('model');
  // The Repos say which `&name` is a chip. Only a link for a new Session needs a list that failed to load.
  const waiting = repos.isPending || (fresh !== null && repos.data === undefined);

  useEffect(() => {
    if (raw === null || waiting) return;
    const known = repos.data?.data ?? [];
    const { text, stripped } = cleanPrompt(raw);
    setParams(
      (now) => {
        const out = new URLSearchParams(now);
        for (const name of ['prompt', 'new', 'repo', 'model']) out.delete(name);
        return out;
      },
      { replace: true },
    );
    const draftKey = session !== null && fresh === null ? sessionDraftKey(session) : null;
    const put = () => {
      if (draftKey !== null) setStored(draftKey, z.string(), '', text);
      else {
        const target = repoParam ? repoOf(known, repoParam) : undefined;
        if (repoParam && !target) showPaletteNotice(`No imported Repo is ${repoParam}. The form starts with no Repo.`);
        setStored(NEW_REPO_KEY, z.string(), '', target?.id ?? NO_REPO);
        pending = { prompt: text, model };
        requestNew();
      }
      if (stripped) showPaletteNotice('The link held hidden characters. They were taken out of the prompt.');
    };
    const draft = draftKey === null ? '' : readStored(draftKey, z.string(), '');
    const replaces = draft.trim() !== '' && draft !== text;
    const chips = chipsIn(text, { repos: new Set(known.map((repo) => repo.name)) }).length > 0;
    if (replaces || (chips && draft !== text)) setAsking({ text, stripped, replaces, put });
    else put();
  }, [raw, session, fresh, repoParam, model, waiting, repos.data, requestNew, setParams]);

  if (asking === null) return null;
  return (
    <ConfirmDialog
      title={asking.replaces ? 'Replace the draft?' : "Use this link's prompt?"}
      action={asking.replaces ? 'Replace' : 'Use prompt'}
      onConfirm={() => {
        asking.put();
        setAsking(null);
      }}
      onCancel={() => setAsking(null)}
    >
      <p className="m-0 mb-2">
        {asking.replaces
          ? "This Session's message box holds text you have not sent. The link's prompt takes its place:"
          : 'The message box shows parts of it as chips. This is all of its text:'}
      </p>
      <pre className="m-0 max-h-60 overflow-auto rounded-md bg-bg p-2 font-mono text-[11px] wrap-anywhere whitespace-pre-wrap text-text">
        {asking.text}
      </pre>
      {asking.stripped && <p className="m-0 mt-2">The link held hidden characters. They were taken out.</p>}
    </ConfirmDialog>
  );
}
