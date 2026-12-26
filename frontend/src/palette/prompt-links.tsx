import type { Repo } from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { create } from 'zustand';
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
/** Blank space, the empty braille pattern included. */
const BLANK = /[\s\u2800]{3,}/g;
/** Blank space this long, or of more lines than this, could push words out of the message box's view. */
const BLANK_MAX = { chars: 80, lines: 4 };
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;

/**
 * A link's prompt without its invisible characters and long blank space, cut to the limit, and what was changed, in the
 * operator's words.
 */
function cleanPrompt(raw: string): { text: string; changed: string } {
  const drawn = raw.replace(DRAWN_OR_INVISIBLE, (_, kept?: string) => kept ?? '');
  const text = drawn.replace(BLANK, (blank) =>
    blank.length > BLANK_MAX.chars || blank.split(LINE_BREAK).length > BLANK_MAX.lines ? '\n\n' : blank,
  );
  const changes = [
    drawn.length !== raw.length && 'The link held hidden characters. They were taken out of the prompt.',
    text.length !== drawn.length && 'The link held long blank space. It was cut to one empty line.',
    text.length > PROMPT_LINK_MAX && 'The prompt was cut at 8,000 characters.',
  ];
  return { text: text.slice(0, PROMPT_LINK_MAX), changed: changes.filter(Boolean).join(' ') };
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

/** What a link asked the New Session form for, and what was changed in its prompt. */
type LinkedPrompt = { prompt: string; model: string | null; changed: string };

/** The link that opened the New Session form, kept until the form makes the Session or closes. */
const usePending = create<{ linked: LinkedPrompt | null }>(() => ({ linked: null }));

/** Hands a new Session the prompt and model of the link that opened the form, or forgets them when the form closes. */
export function takePendingPrompt(): LinkedPrompt | null {
  const { linked } = usePending.getState();
  usePending.setState({ linked: null });
  return linked;
}

/** In the New Session form: the prompt and model its link brings, whole and as plain text, before Start. */
export function PendingPrompt() {
  const linked = usePending((state) => state.linked);
  if (linked === null) return null;
  return (
    <section
      aria-label="The link's prompt"
      className="flex flex-col gap-1.5 rounded-md bg-bg p-2 text-xs text-neutral-700"
    >
      <p className="m-0">
        A link fills the message box with this{linked.model && ` and sets the model to ${linked.model}`}. Nothing is
        sent.
      </p>
      <pre className="m-0 max-h-40 overflow-auto font-mono text-[11px] wrap-anywhere whitespace-pre-wrap text-text">
        {linked.prompt}
      </pre>
      {linked.changed && <p className="m-0">{linked.changed}</p>}
    </section>
  );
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
type Asking = { text: string; changed: string; replaces: boolean; put: () => void };

/**
 * Opens what a prompt link asks for, on the Sessions page. With `session`, its message box gets the prompt. With `new`,
 * the New Session form opens in the Repo `repo` names and shows the prompt, and the Session it makes gets the prompt
 * and the model. A prompt that would replace a draft, or that holds a chip, shows whole as text first: a chip hides
 * part of what it stands for. A link never sends, and never changes an Access mode or a branch.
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
    const { text, changed } = cleanPrompt(raw);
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
        usePending.setState({ linked: { prompt: text, model, changed } });
        requestNew();
      }
      if (changed) showPaletteNotice(changed);
    };
    const draft = draftKey === null ? '' : readStored(draftKey, z.string(), '');
    const replaces = draft.trim() !== '' && draft !== text;
    const chips = chipsIn(text, { repos: new Set(known.map((repo) => repo.name)) }).length > 0;
    if (replaces || (chips && draft !== text)) setAsking({ text, changed, replaces, put });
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
      {asking.changed && <p className="m-0 mt-2">{asking.changed}</p>}
    </ConfirmDialog>
  );
}
