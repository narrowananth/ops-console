import {
  AGENT_MODELS,
  AGENT_NAME,
  type FileMenuItem,
  PrState,
  type PullRequestSummary,
  type Repo,
  type Session,
  type SkillMenuItem,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { FolderIcon } from '../components/ui/icons';
import { useSkillsInSlash } from '../lib/composer-settings';
import { useFileMenu, useRepoPullRequests, useRepoSessions, useSkillMenu } from '../lib/queries';
import { ascending } from '../lib/sort';
import { KindBadge } from '../skills/kind-badge';
import {
  CHIP_CLASS,
  filePath,
  folderPath,
  MENTION_NOUN,
  type MentionKind,
  modelMention,
  pullRequestLink,
  sessionLink,
  type Token,
  taggable,
} from './mentions';

/** A Session action the `/` menu runs; the message is cleared when it runs. */
export type ComposerCommand = { name: string; description: string; run: () => void };

type Mode = 'skills' | 'commands' | 'files' | 'repos' | 'pulls';

/** `value` after it has held still for `ms`: a menu asks the daemon once the typing pauses, not at each key. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** A row of whichever menu is open: how it looks and what picking it does. */
type Entry = { key: string; row: ReactNode; pick: () => void };

/** A row's key: two skills of one name differ by kind (a Project `pr` and an Ops Console `pr`). */
const keyOf = (item: SkillMenuItem) => `${item.kind}:${item.name}`;

const MODE: Record<Token['trigger'], Mode> = {
  $: 'skills',
  '/': 'commands',
  '@': 'files',
  '&': 'repos',
  '#': 'pulls',
};

const HINT: Record<Mode, string> = {
  skills: 'Enter picks, Esc closes. What you type after the name is the task.',
  commands: 'Enter runs it, Esc closes.',
  files:
    'Enter inserts it: the agent reads a Session on demand, and a model or folder does not change this Session. Esc closes.',
  repos: 'Enter inserts the name; sending opens it to this Session. Esc closes.',
  pulls: 'Type digits for a number or a word to search. Enter inserts it, Esc closes.',
};

const TITLE: Record<Mode, string> = {
  skills: 'Skills',
  commands: 'Commands',
  files: 'Mentions',
  repos: 'Repos',
  pulls: 'Pull requests',
};

/** How many Sessions, Repos and models the `@` menu lists above the files. */
const MENTION_ROWS = 6;

/** A kind's tag on a row of the `@` menu. */
const Kind = ({ kind }: { kind: MentionKind }) => (
  <span className={`${CHIP_CLASS[kind]} flex-none text-[11px]`}>{MENTION_NOUN[kind]}</span>
);

const includes = (value: string, q: string) => value.toLowerCase().includes(q.toLowerCase());

/**
 * The Sessions an `@` lists, linked ones first (t3code): the Session it was spawned by or asks beside, its side chats and
 * the Sessions it spawned; then the rest, newest first. Never the Session itself.
 */
export function mentionableSessions(all: Session[], self: Session | null, q: string): Session[] {
  const linked = new Set<string>(
    self === null
      ? []
      : [
          ...(self.spawned_by ? [self.spawned_by.id] : []),
          ...(self.side_chat_of ? [self.side_chat_of.id] : []),
          ...self.side_chats.map((chat) => chat.id),
          ...self.spawned.map((child) => child.id),
        ],
  );
  const matching = all.filter(
    (session) => session.id !== self?.id && session.archived_at === null && includes(session.title, q),
  );
  return [...matching.filter((one) => linked.has(one.id)), ...matching.filter((one) => !linked.has(one.id))];
}

/**
 * The pull requests `#` lists (t3code): the Session's own first, then the Repo's open ones, newest first. Digits match
 * the number from its start; a word matches the title, branch or author.
 */
export function matchingPullRequests(
  open: PullRequestSummary[],
  own: { number: number }[],
  q: string,
): PullRequestSummary[] {
  const needle = q.trim().toLowerCase();
  const fits = (pull: PullRequestSummary) =>
    needle === ''
      ? true
      : /^\d+$/.test(needle)
        ? String(pull.number).startsWith(needle)
        : includes(pull.title, needle) || includes(pull.branch, needle) || includes(pull.author, needle);
  const unique = [...new Map(open.map((pull) => [pull.number, pull])).values()];
  const mine = new Set(own.map((one) => one.number));
  const listed = unique.filter(fits);
  return [...listed.filter((pull) => mine.has(pull.number)), ...listed.filter((pull) => !mine.has(pull.number))];
}

/**
 * The menus above a Session's composer: `$` skills (Ops Console, Custom and, in a Repo, Project), `/` commands for the
 * Session, `@` files of the Session's Repo, or of every imported Repo when it has none, and `&` the other Repos it may
 * open. Each reads when it opens.
 * The word before the cursor opens a menu wherever it sits in the message. Arrows move, Enter or Tab picks, Escape closes until the word changes.
 */
export function useComposerMenus({
  sessionId,
  token,
  enabled,
  repos,
  reposEnabled,
  ownRepoId,
  commands,
  replaceToken,
  onSkill,
}: {
  sessionId: string;
  /** The `$`, `@`, `/` or `&` word before the cursor, wherever it is in the message. */
  token: Token | null;
  enabled: boolean;
  /** The imported Repos, and whether the Session may open others (not a PR Session). */
  repos: Repo[];
  reposEnabled: boolean;
  /** The Session's own Repo, which `&` does not offer. */
  ownRepoId: string | null;
  commands: ComposerCommand[];
  /** Puts the mention (`$name`, `@path`, `&name`) in the place of the word, or takes the word out for null. */
  replaceToken: (raw: string | null) => void;
  /** A skill was picked: the message may run it. */
  onSkill: (item: SkillMenuItem) => void;
}): { onKey: (event: KeyboardEvent) => boolean; menu: ReactNode; activeId: string | undefined } {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const wanted = enabled && token && dismissed !== token.key ? MODE[token.trigger] : null;
  const mode = wanted === 'repos' && !reposEnabled ? null : wanted;
  const q = token?.query ?? '';
  const asked = useSettled(q, 120);
  // Settings › Chat › Skills in the / menu: `/` lists skills after the commands.
  const skillsInSlash = useSkillsInSlash();
  const skills = useSkillMenu(sessionId, asked, mode === 'skills' || (mode === 'commands' && skillsInSlash));
  const skillEntry = (item: SkillMenuItem): Entry => ({
    key: keyOf(item),
    pick: () => {
      onSkill(item);
      replaceToken(`$${item.name}`);
    },
    row: (
      <>
        <span className="flex-none font-mono font-semibold">${item.name}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-neutral-700">{item.description}</span>
        <KindBadge kind={item.kind} name={item.name} pack={item.pack} />
      </>
    ),
  });
  const files = useFileMenu(sessionId, asked, mode === 'files');
  const allSessions = useRepoSessions();
  const self = allSessions.data?.find((one) => one.id === sessionId) ?? null;
  const pullRepo = self?.repo_id ?? null;
  const openPulls = useRepoPullRequests(pullRepo, PrState.Open, mode === 'pulls');
  const mergedPulls = useRepoPullRequests(pullRepo, PrState.Merged, mode === 'pulls');

  const entries: Entry[] =
    mode === 'skills'
      ? (skills.data?.items ?? []).map(skillEntry)
      : mode === 'commands'
        ? [
            ...matching(commands, q).map((command) => ({
              key: command.name,
              pick: () => {
                replaceToken(null);
                command.run();
              },
              row: (
                <>
                  <span className="flex-none font-mono font-semibold">/{command.name}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-neutral-700">{command.description}</span>
                </>
              ),
            })),
            ...(skillsInSlash ? (skills.data?.items ?? []).map(skillEntry) : []),
          ]
        : mode === 'files'
          ? [
              ...mentionableSessions(allSessions.data ?? [], self, q)
                .slice(0, MENTION_ROWS)
                .map((session) => ({
                  key: `session:${session.id}`,
                  pick: () => replaceToken(sessionLink(session.title, session.id)),
                  row: (
                    <>
                      <Kind kind="session" />
                      <span className="min-w-0 flex-1 truncate font-semibold">{session.title}</span>
                      {session.side_chat_of && <span className="flex-none text-xs text-neutral-700">side chat</span>}
                    </>
                  ),
                })),
              ...ascending(
                repos.filter((repo) => !repo.missing && includes(repo.name, q)),
                (repo) => repo.name,
              )
                .slice(0, MENTION_ROWS)
                .map((repo) => ({
                  key: `repo:${repo.id}`,
                  pick: () => replaceToken(folderPath(repo.path)),
                  row: (
                    <>
                      <Kind kind="folder" />
                      <span className="flex-none font-mono font-semibold">{repo.name}</span>
                      <span className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-700">{repo.path}</span>
                    </>
                  ),
                })),
              ...(q === ''
                ? []
                : AGENT_MODELS.filter(
                    (model) => includes(model.name, q) || includes(model.id, q) || includes(AGENT_NAME[model.agent], q),
                  )
                    .slice(0, MENTION_ROWS)
                    .map((model) => ({
                      key: `model:${model.id}`,
                      pick: () => replaceToken(modelMention(model.id)),
                      row: (
                        <>
                          <Kind kind="model" />
                          <span className="flex-none font-semibold">{model.name}</span>
                          <span className="min-w-0 flex-1 truncate text-xs text-neutral-700">
                            {AGENT_NAME[model.agent]} · {model.id}
                          </span>
                        </>
                      ),
                    }))),
              ...(files.data?.items ?? []).map((item: FileMenuItem) => ({
                key: item.path,
                pick: () => replaceToken(filePath(item.path)),
                row: (
                  <>
                    <span className="max-w-[55%] flex-none truncate font-mono font-semibold">{item.name}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-700">{item.dir}</span>
                    {item.repo && (
                      <span className="flex-none rounded-full bg-neutral-200 px-1.5 text-xs text-neutral-700">
                        {item.repo}
                      </span>
                    )}
                  </>
                ),
              })),
            ]
          : mode === 'pulls'
            ? matchingPullRequests(
                [...(openPulls.data?.data ?? []), ...(mergedPulls.data?.data ?? [])],
                self?.pull_requests ?? [],
                q,
              ).map((pull) => ({
                key: `pr:${pull.number}`,
                pick: () => replaceToken(pullRequestLink(pull.number, pull.title, pull.url)),
                row: (
                  <>
                    <span className="flex-none font-mono font-semibold">#{pull.number}</span>
                    <span className="min-w-0 flex-1 truncate">{pull.title}</span>
                    <span className="flex-none text-xs text-neutral-700">
                      {pull.state === PrState.Merged ? 'merged' : pull.author}
                    </span>
                  </>
                ),
              }))
            : mode === 'repos'
              ? ascending(
                  repos.filter(
                    (repo) =>
                      repo.id !== ownRepoId &&
                      !repo.missing &&
                      taggable(repo.name) &&
                      repo.name.toLowerCase().startsWith(q.toLowerCase()),
                  ),
                  (repo) => repo.name,
                ).map((repo) => ({
                  key: repo.id,
                  pick: () => replaceToken(`&${repo.name}`),
                  row: (
                    <>
                      <span className="flex-none text-neutral-700">
                        <FolderIcon size={16} />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono font-semibold">{repo.name}</span>
                      {repo.remote_slug && (
                        <span className="min-w-0 max-w-[45%] flex-none truncate text-xs text-neutral-700">
                          {repo.remote_slug}
                        </span>
                      )}
                    </>
                  ),
                }))
              : [];

  // biome-ignore lint/correctness/useExhaustiveDependencies: the pick goes back to the first row whenever the word changes
  useEffect(() => setActive(0), [token?.text]);

  const onKey = (event: KeyboardEvent): boolean => {
    if (mode === null || event.isComposing) return false;
    if (event.key === 'Escape') {
      setDismissed(token?.key ?? null);
      return true;
    }
    if (entries.length === 0) return false;
    if (event.key === 'ArrowDown') setActive((now) => (now + 1) % entries.length);
    else if (event.key === 'ArrowUp') setActive((now) => (now - 1 + entries.length) % entries.length);
    else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      entries[Math.min(active, entries.length - 1)]?.pick();
    } else return false;
    return true;
  };

  if (mode === null) return { onKey, menu: null, activeId: undefined };
  const optionId = (index: number) => `${listId}-${index}`;
  const query = mode === 'skills' ? skills : mode === 'pulls' ? (pullRepo === null ? null : openPulls) : null;
  return {
    onKey,
    activeId: entries.length > 0 ? optionId(Math.min(active, entries.length - 1)) : undefined,
    menu: (
      <div
        role="listbox"
        data-slot="popover"
        aria-label={TITLE[mode]}
        className="flex min-h-0 flex-col overflow-y-auto rounded-lg border border-line bg-popover p-1.5 shadow-lg"
      >
        <div className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-[0.06em] text-neutral-700 uppercase">
          {TITLE[mode]}
        </div>
        {query?.isError ? (
          <p role="alert" className="m-0 px-2.5 py-2 text-xs text-accent-700">
            Could not read {TITLE[mode].toLowerCase()}: {query.error.message}
          </p>
        ) : query && query.data === undefined ? (
          <p className="m-0 px-2.5 py-2 text-xs text-neutral-700">Reading {TITLE[mode].toLowerCase()}…</p>
        ) : entries.length === 0 ? (
          <p className="m-0 px-2.5 py-2 text-xs text-neutral-700">
            {mode === 'skills' && q === '' ? (
              <>
                No skills yet. Install some from <Link to="/skills?tab=discover">Discover</Link>.
              </>
            ) : mode === 'pulls' && pullRepo === null ? (
              'This Session has no Repo, so it has no pull requests to mention.'
            ) : mode === 'files' && files.data === undefined ? (
              'Reading files…'
            ) : mode === 'repos' && q === '' ? (
              <>
                No other Repos yet. Import one on <Link to="/repos">Repos</Link>.
              </>
            ) : (
              `No ${TITLE[mode].toLowerCase()} match`
            )}
          </p>
        ) : (
          entries.map((entry, index) => (
            <div
              key={entry.key}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              tabIndex={-1}
              // Keeps the focus in the message while a row is clicked.
              onMouseDown={(event) => event.preventDefault()}
              onClick={entry.pick}
              onKeyDown={() => undefined}
              onMouseEnter={() => setActive(index)}
              className={`flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] ${index === active ? 'bg-accent-100 text-accent-900' : 'text-text hover:bg-neutral-200'}`}
            >
              {entry.row}
            </div>
          ))
        )}
        <p className="m-0 mt-1 border-t border-line px-2.5 pt-1.5 text-[11px] text-neutral-700">{HINT[mode]}</p>
      </div>
    ),
  };
}

/** Commands whose name starts with the text, then those that hold it, then those whose description does. */
function matching(commands: ComposerCommand[], q: string): ComposerCommand[] {
  const needle = q.trim().toLowerCase();
  if (needle === '') return commands;
  const starts = commands.filter((command) => command.name.startsWith(needle));
  const holds = commands.filter((command) => !command.name.startsWith(needle) && command.name.includes(needle));
  const described = commands.filter(
    (command) => !command.name.includes(needle) && command.description.toLowerCase().includes(needle),
  );
  return [...starts, ...holds, ...described];
}
