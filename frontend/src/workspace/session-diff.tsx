import {
  commitPageUrl,
  DiffSource,
  type Repo,
  type Session,
  type SessionCheckpoint,
  type SessionDiffFile,
  SessionDiffStatus,
} from '@ops-console/shared';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { contextMenuHandlers } from '../components/ui/context-menu';
import { DiffStat } from '../components/ui/diff';
import { Dropdown, type DropdownOption } from '../components/ui/dropdown';
import { CopyIcon } from '../components/ui/icons';
import { useCopy } from '../lib/clipboard';
import { type FileOpener, type FileTarget, fileMenuEntries, useFileOpener, useSessionFile } from '../lib/editors';
import { type DiffRequest, useCheckpoints, useDiffCommits, useDiffRefs, useSessionDiff } from '../lib/queries';
import { randomId } from '../lib/random-id';
import { setStored, useStored } from '../lib/remember';
import { ago, when } from '../monitor/scan-scope';
import { DiffFileTree } from './diff-file-tree';
import { DiffFileView, type FileContext } from './diff-file-view';
import { DIFF_SETTINGS, useDiffSetting, useIgnoreWhitespace } from './diff-settings';
import { addReviewComment, removeReviewComment, useReviewComments } from './review-comments';
import { isTestFile } from './test-files';

/** The diff panel's size: its width when the operator has not dragged it, its narrowest, and the room the conversation keeps. */
export const DIFF_PANEL = { key: 'workspace.session-diff-width', initial: 560, narrowest: 320, keep: 360 };

/**
 * What the panel shows (T3 Code's diff sources): Changes, the branch against its base; Uncommitted, the working tree
 * against HEAD; one turn, a range of turns `from` to `turn`, or the latest; one commit of the branch. `repo_id` picks an
 * Opened Repo, its git or its Turn checkpoints.
 */
const selectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('branch'), base: z.string().nullable(), repo_id: z.string().nullable() }),
  z.object({ kind: z.literal('uncommitted'), repo_id: z.string().nullable() }),
  z.object({ kind: z.literal('latest'), repo_id: z.string().nullable().default(null) }),
  z.object({
    kind: z.literal('turn'),
    turn: z.number().int(),
    from: z.number().int().nullable().default(null),
    repo_id: z.string().nullable().default(null),
  }),
  z.object({
    kind: z.literal('commit'),
    sha: z.string(),
    base: z.string().nullable(),
    repo_id: z.string().nullable(),
  }),
]);
export type DiffSelection = z.infer<typeof selectionSchema>;

/** The source a Session opens on before the operator picks one: the last of Changes, Uncommitted or Latest turn picked. */
const DEFAULT_SOURCE = { key: 'workspace.diff-default-source', schema: z.enum(['branch', 'uncommitted', 'latest']) };
const selectionKey = (sessionId: string) => `workspace.diff-selection.${sessionId}`;
const BRANCH: DiffSelection = { kind: 'branch', base: null, repo_id: null };

function defaultSelection(source: 'branch' | 'uncommitted' | 'latest'): DiffSelection {
  if (source === 'uncommitted') return { kind: 'uncommitted', repo_id: null };
  if (source === 'latest') return { kind: 'latest', repo_id: null };
  return BRANCH;
}

/** Points the Session's panel at its latest turn, as a turn that changed enough does when it ends. */
export function showLatestTurn(sessionId: string): void {
  setStored(selectionKey(sessionId), selectionSchema, BRANCH, { kind: 'latest', repo_id: null });
}

const AUTOMATIC = '__automatic__';
const SESSION_FOLDER = '__session_folder__';

const STATUS: Record<SessionDiffStatus, { letter: string; tone: string; word: string }> = {
  [SessionDiffStatus.Added]: { letter: 'A', tone: 'text-diff-add-text', word: 'added' },
  [SessionDiffStatus.Modified]: { letter: 'M', tone: 'text-warn', word: 'modified' },
  [SessionDiffStatus.Deleted]: { letter: 'D', tone: 'text-diff-del-text', word: 'deleted' },
  [SessionDiffStatus.Renamed]: { letter: 'R', tone: 'text-diff-hunk-text', word: 'renamed' },
};

/**
 * The Diff panel beside the conversation, with T3 Code's controls: the source (Changes, Uncommitted, a turn, a commit),
 * the Repo and the base compared with, the totals, Refresh, Expand or Collapse all, unified or split, wrap, hide
 * whitespace, hide test files, the file tree and Find (mod+f). Picking lines in a file leaves a comment for the agent in
 * the composer.
 */
export function DiffPanel({
  session,
  repos,
  onClose,
  onPreview,
}: {
  session: Session;
  repos: Repo[];
  onClose: () => void;
  /** Shows a file in the right panel's File tab. */
  onPreview?: (target: FileTarget) => void;
}) {
  const id = session.id;
  const [defaultSource, setDefaultSource] = useStored(DEFAULT_SOURCE.key, DEFAULT_SOURCE.schema, 'branch');
  const [selection, setSelection] = useStored(selectionKey(id), selectionSchema, defaultSelection(defaultSource));
  const [layout, setLayout] = useDiffSetting(DIFF_SETTINGS.layout);
  const [wrapDefault] = useDiffSetting(DIFF_SETTINGS.wrap);
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null);
  const wrap = wrapOverride ?? wrapDefault;
  const [ignoreWhitespace, setIgnoreWhitespace] = useIgnoreWhitespace();
  const [filesCollapsed] = useDiffSetting(DIFF_SETTINGS.filesCollapsed);
  const [treeOpen, setTreeOpen] = useDiffSetting(DIFF_SETTINGS.fileTree);
  const [hideTests, setHideTests] = useDiffSetting(DIFF_SETTINGS.hideTests);
  const [comments] = useReviewComments(id);

  // An Opened Repo closed since is no longer read: the Session's own folder is.
  const pickedRepoId = 'repo_id' in selection ? selection.repo_id : null;
  const repoId = pickedRepoId && session.extra_repo_ids.includes(pickedRepoId) ? pickedRepoId : null;

  const checkpoints = useCheckpoints(id, true);
  // The turns, each as the picked folder's checkpoint holds it: the Session's own, or an Opened Repo's.
  const turns = useMemo(
    () =>
      (checkpoints.data?.data ?? [])
        .filter((row) => row.ordinal > 0)
        .map((row) => turnIn(row, repoId))
        .sort((a, b) => b.ordinal - a.ordinal),
    [checkpoints.data, repoId],
  );
  const latest = turns[0];
  const isTurn = selection.kind === 'latest' || selection.kind === 'turn';
  const turn =
    selection.kind === 'latest'
      ? (latest?.ordinal ?? null)
      : selection.kind === 'turn'
        ? (turns.find((row) => row.ordinal === selection.turn)?.ordinal ?? latest?.ordinal ?? null)
        : null;
  // The range's first turn; null for one turn. A first turn after the last one shown is dropped.
  const from =
    selection.kind === 'turn' && selection.from !== null && turn !== null && selection.from < turn
      ? selection.from
      : null;
  // A turn a rewind took away falls back to the latest one (T3 Code's reconcileTurnSelection).
  useEffect(() => {
    if (selection.kind === 'turn' && checkpoints.isSuccess && !turns.some((row) => row.ordinal === selection.turn)) {
      setSelection({ kind: 'latest', repo_id: selection.repo_id });
    }
  }, [selection, turns, checkpoints.isSuccess, setSelection]);

  const base = selection.kind === 'branch' || selection.kind === 'commit' ? selection.base : null;
  const request: DiffRequest = isTurn
    ? { source: DiffSource.Turn, turn, from_turn: from, repo_id: repoId, ignore_whitespace: ignoreWhitespace }
    : selection.kind === 'uncommitted'
      ? { source: DiffSource.Uncommitted, repo_id: repoId, ignore_whitespace: ignoreWhitespace }
      : selection.kind === 'commit'
        ? { source: DiffSource.Commit, commit: selection.sha, repo_id: repoId, ignore_whitespace: ignoreWhitespace }
        : { source: DiffSource.Branch, base, repo_id: repoId, ignore_whitespace: ignoreWhitespace };
  const diff = useSessionDiff(id, !isTurn || turn !== null, request);
  // Read on any source: the picker lists the commits from a turn too.
  const commits = useDiffCommits(id, repoId, base, true);
  const refs = useDiffRefs(id, repoId, selection.kind === 'branch');

  const ownRepo = repos.find((one) => one.id === session.repo_id) ?? null;
  const opened = repos.filter((one) => session.extra_repo_ids.includes(one.id));
  const pickedRepo = repoId === null ? ownRepo : (repos.find((one) => one.id === repoId) ?? null);
  const folderName = ownRepo?.name ?? 'Session folder';

  // The section a comment belongs to, and its name for the agent.
  const commitRow = selection.kind === 'commit' ? commits.data?.commits.find((one) => one.sha === selection.sha) : null;
  // A turn's number comes back after a rewind: its time keeps a dropped turn's comments off the new one.
  const section = isTurn
    ? `turn:${from ?? turn}-${turn}:${repoId ?? ''}:${turns.find((row) => row.ordinal === turn)?.created_at ?? ''}`
    : selection.kind === 'commit'
      ? `commit:${selection.sha}`
      : `${selection.kind}:${repoId ?? ''}`;
  const sectionTitle = isTurn
    ? `${from === null ? `Turn ${turn ?? '?'}` : `Turns ${from} to ${turn}`}${repoId === null ? '' : ` in ${pickedRepo?.name ?? 'the Opened Repo'}`}`
    : selection.kind === 'commit'
      ? (diff.data?.commit?.subject ?? commitRow?.subject ?? `Commit ${selection.sha.slice(0, 7)}`)
      : selection.kind === 'uncommitted'
        ? 'Uncommitted'
        : 'Changes';

  // Folds per section: a file the operator has not folded or opened follows Settings › Diffs.
  const [folds, setFolds] = useState<Record<string, Record<string, boolean>>>({});
  const sectionFolds = folds[section] ?? {};
  const isCollapsed = (file: SessionDiffFile) => sectionFolds[file.name] ?? filesCollapsed;
  const setFold = (names: string[], collapsed: boolean) =>
    setFolds((now) => ({
      ...now,
      [section]: { ...(now[section] ?? {}), ...Object.fromEntries(names.map((name) => [name, collapsed])) },
    }));

  const files = diff.data?.files ?? [];
  const testCount = files.filter((file) => isTestFile(file.name)).length;
  const [revealed, setRevealed] = useState<string | null>(null);
  const shown = files.filter((file) => !hideTests || file.name === revealed || !isTestFile(file.name));
  const allCollapsed = shown.length > 0 && shown.every(isCollapsed);

  // Find in the diff: every line of the shown files holding the text, in order.
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const findBox = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!findOpen || needle === '') return [];
    return shown.flatMap((file) =>
      file.lines.flatMap((line, index) =>
        !/^@@ /.test(line.text) && line.text.toLowerCase().includes(needle) ? [{ file: file.name, index }] : [],
      ),
    );
  }, [shown, query, findOpen]);
  const current = matches.length === 0 ? null : matches[Math.min(at, matches.length - 1)];
  // Files holding a match open, as T3 Code unfolds them.
  const matchedFiles = useMemo(() => [...new Set(matches.map((match) => match.file))], [matches]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens the files a new search matched, once
  useEffect(() => {
    if (matchedFiles.length > 0) setFold(matchedFiles, false);
  }, [matchedFiles.join('\n')]);
  const body = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when the match moves
  useEffect(() => {
    body.current?.querySelector('[data-find-current]')?.scrollIntoView({ block: 'center' });
  }, [current?.file, current?.index, folds]);
  const step = (by: number) => matches.length > 0 && setAt((now) => (now + by + matches.length) % matches.length);

  // A file picked in the tree opens and scrolls into view.
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  useEffect(() => {
    if (scrollTo === null) return;
    body.current?.querySelector(`[data-diff-file="${CSS.escape(scrollTo)}"]`)?.scrollIntoView({ block: 'start' });
    setScrollTo(null);
  }, [scrollTo]);
  const reveal = (name: string) => {
    setRevealed(name);
    setFold([name], false);
    setScrollTo(name);
  };

  const pick = (value: string) => {
    if (value === 'branch') {
      setSelection({ kind: 'branch', base, repo_id: repoId });
      setDefaultSource('branch');
    } else if (value === 'uncommitted') {
      setSelection({ kind: 'uncommitted', repo_id: repoId });
      setDefaultSource('uncommitted');
    } else if (value === 'latest') {
      setSelection({ kind: 'latest', repo_id: repoId });
      setDefaultSource('latest');
    } else if (value.startsWith('turn:')) {
      setSelection({ kind: 'turn', turn: Number(value.slice(5)), from: null, repo_id: repoId });
    } else if (value.startsWith('commit:')) {
      const sha = value.slice(7);
      // Picking the commit shown again goes back to Changes.
      if (selection.kind === 'commit' && selection.sha === sha) setSelection({ kind: 'branch', base, repo_id: repoId });
      else setSelection({ kind: 'commit', sha, base, repo_id: repoId });
    }
  };
  const pickRepo = (value: string) => {
    const next = value === SESSION_FOLDER ? null : value;
    if (next === repoId) return;
    // A commit or base of the Repo left behind means nothing in the next one; a turn is the same turn in it.
    setSelection(
      selection.kind === 'uncommitted'
        ? { kind: 'uncommitted', repo_id: next }
        : selection.kind === 'latest'
          ? { kind: 'latest', repo_id: next }
          : selection.kind === 'turn'
            ? { ...selection, repo_id: next }
            : { kind: 'branch', base: null, repo_id: next },
    );
  };
  const pickFrom = (value: string) => {
    if (turn === null) return;
    const first = Number(value);
    setSelection({ kind: 'turn', turn, from: first < turn ? first : null, repo_id: repoId });
  };
  // The turns a range can start from: the shown turn and the ones before it that hold a checkpoint.
  const fromOptions: DropdownOption<string>[] =
    turn === null
      ? []
      : turns
          .filter((row) => row.ordinal <= turn)
          .map((row) => ({
            value: String(row.ordinal),
            label: row.ordinal === turn ? `Turn ${turn} only` : `From turn ${row.ordinal}`,
            description: row.ordinal === turn ? 'This turn’s changes' : `Turns ${row.ordinal} to ${turn} together`,
            disabled: row.status === 'missing',
          }));

  const sourceValue = isTurn
    ? turn !== null && turn === latest?.ordinal
      ? 'latest'
      : `turn:${turn}`
    : selection.kind === 'commit'
      ? `commit:${selection.sha}`
      : selection.kind;
  const sourceOptions: DropdownOption<string>[] = [
    {
      value: 'branch',
      label: 'Changes',
      description: 'The branch against its base: its commits and the files changed',
    },
    { value: 'uncommitted', label: 'Uncommitted', description: 'The files changed since the last commit' },
    ...(latest
      ? [{ value: 'latest', label: 'Latest turn', description: `Turn ${latest.ordinal}, ${when(latest.created_at)}` }]
      : []),
    ...turns.map((row) => ({
      value: `turn:${row.ordinal}`,
      label: `Turn ${row.ordinal}`,
      description: turnDescription(row),
      group: 'Turns',
      disabled: row.status === 'missing',
    })),
    ...commitOptions(commits.data, commits.isPending, commits.error?.message ?? null),
  ];
  if (
    isTurn &&
    turn !== null &&
    sourceValue === `turn:${turn}` &&
    !sourceOptions.some((one) => one.value === sourceValue)
  ) {
    sourceOptions.push({ value: sourceValue, label: `Turn ${turn}`, group: 'Turns' });
  }
  if (selection.kind === 'commit' && !sourceOptions.some((one) => one.value === sourceValue)) {
    sourceOptions.push({ value: sourceValue, label: sectionTitle, group: 'Commits' });
  }
  const shownSha = selection.kind === 'commit' ? (diff.data?.commit?.sha ?? selection.sha) : null;
  const shaUrl = shownSha && pickedRepo ? commitPageUrl(pickedRepo.host, pickedRepo.remote_slug, shownSha) : null;

  const head = diff.data?.branch ?? 'HEAD';
  const baseOptions: DropdownOption<string>[] = [
    { value: AUTOMATIC, label: 'Automatic', description: refs.data?.automatic ?? 'The default branch' },
    ...(refs.data?.choices ?? []).flatMap((choice) => [
      ...(choice.local && choice.local !== head ? [{ value: choice.local, label: choice.label }] : []),
      ...(choice.remote
        ? [{ value: choice.remote, label: choice.remote, tag: choice.local ? 'Remote' : 'Remote only' }]
        : []),
    ]),
  ];
  if (base && !baseOptions.some((one) => one.value === base)) baseOptions.push({ value: base, label: base });

  const opener = useFileOpener(id, session.folder, Object.fromEntries(opened.map((one) => [one.id, one.path])));
  const notGit = diff.error?.message.includes('not a git repository') ?? false;
  const waiting = diff.isPending && diff.fetchStatus !== 'idle';

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      setFindOpen(true);
      requestAnimationFrame(() => findBox.current?.select());
    }
  };

  return (
    <aside
      aria-label="Diff"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg outline-none"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Dropdown
          label="Diff source"
          caption=""
          value={sourceValue}
          options={sourceOptions}
          onChange={pick}
          searchable
          compact
          align="left"
          listClassName="w-80"
        />
        {shownSha &&
          (shaUrl ? (
            <a
              href={shaUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={shaUrl}
              className="font-mono text-xs text-neutral-700 underline underline-offset-4"
            >
              {shownSha.slice(0, 7)}
            </a>
          ) : (
            <span className="font-mono text-xs text-neutral-700">{shownSha.slice(0, 7)}</span>
          ))}
        {isTurn && fromOptions.length > 1 && (
          <Dropdown
            label="Turn range"
            caption=""
            value={String(from ?? turn)}
            options={fromOptions}
            onChange={pickFrom}
            compact
            align="left"
            title="Show this turn alone, or several turns up to it together"
          />
        )}
        {opened.length > 0 && (
          <Dropdown
            label="Repository"
            caption=""
            value={repoId ?? SESSION_FOLDER}
            options={[
              { value: SESSION_FOLDER, label: folderName, description: 'This Session’s own folder' },
              ...opened.map((one) => ({ value: one.id, label: one.name, description: one.path })),
            ]}
            onChange={pickRepo}
            compact
            align="left"
          />
        )}
        {selection.kind === 'branch' && (
          <span
            className="flex min-w-0 items-center gap-1.5 text-xs text-neutral-700"
            title={`Comparing ${head} against ${base ?? 'Automatic'}`}
          >
            <span className="max-w-40 truncate font-mono" title={`${head} → ${diff.data?.base ?? base ?? 'Automatic'}`}>
              {head} →
            </span>
            <Dropdown
              label="Compare with"
              caption=""
              value={base ?? AUTOMATIC}
              options={baseOptions}
              onChange={(value) =>
                setSelection({ kind: 'branch', base: value === AUTOMATIC ? null : value, repo_id: repoId })
              }
              searchable
              compact
              align="left"
              title={`Change what ${head} is compared with. Now ${base ?? `Automatic (${refs.data?.automatic ?? 'default branch'})`}`}
            />
          </span>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {diff.data && files.length > 0 && (
            <DiffStat additions={diff.data.additions} deletions={diff.data.deletions} />
          )}
          {!isTurn && (
            <button
              type="button"
              aria-label={diff.isFetching ? 'Refreshing diff' : 'Refresh diff'}
              title="Read the diff again"
              disabled={diff.isFetching}
              onClick={() => void diff.refetch()}
              className={TOOL}
            >
              {diff.isFetching ? 'Reading…' : 'Refresh'}
            </button>
          )}
          {shown.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setFold(
                  shown.map((file) => file.name),
                  !allCollapsed,
                )
              }
              className={TOOL}
            >
              {allCollapsed ? 'Expand all files' : 'Collapse all files'}
            </button>
          )}
          <fieldset aria-label="Diff layout" className="m-0 flex rounded-md border-0 bg-neutral-200 p-0.5">
            {(['unified', 'split'] as const).map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={layout === one}
                title={one === 'unified' ? 'One column, old lines above new ones' : 'Old and new side by side'}
                onClick={() => setLayout(one)}
                className={`cursor-pointer rounded border-0 px-2 py-0.5 text-xs ${layout === one ? 'bg-card font-semibold text-text shadow-sm' : 'bg-transparent text-neutral-700'}`}
              >
                {one === 'unified' ? 'Unified' : 'Split'}
              </button>
            ))}
          </fieldset>
          <button
            type="button"
            aria-pressed={wrap}
            aria-label={wrap ? 'Disable diff line wrapping' : 'Enable diff line wrapping'}
            onClick={() => setWrapOverride(!wrap)}
            className={`${TOOL} ${wrap ? PRESSED : ''}`}
          >
            Wrap
          </button>
          <button
            type="button"
            aria-pressed={ignoreWhitespace}
            aria-label={ignoreWhitespace ? 'Show whitespace changes' : 'Hide whitespace changes'}
            onClick={() => setIgnoreWhitespace(!ignoreWhitespace)}
            className={`${TOOL} ${ignoreWhitespace ? PRESSED : ''}`}
          >
            ¶ Whitespace
          </button>
          {testCount > 0 && (
            <button
              type="button"
              aria-pressed={hideTests}
              aria-label="Hide test files"
              title={
                hideTests ? `Show ${testCount} hidden test ${testCount === 1 ? 'file' : 'files'}` : 'Hide test files'
              }
              onClick={() => setHideTests(!hideTests)}
              className={`${TOOL} ${hideTests ? PRESSED : ''}`}
            >
              Tests
            </button>
          )}
          {shown.length > 0 && (
            <button
              type="button"
              aria-pressed={treeOpen}
              aria-label={treeOpen ? 'Hide file tree' : 'Show file tree'}
              onClick={() => setTreeOpen(!treeOpen)}
              className={`${TOOL} ${treeOpen ? PRESSED : ''}`}
            >
              Tree
            </button>
          )}
          <button type="button" aria-label="Close the diff" title="Close" onClick={onClose} className={TOOL}>
            ×
          </button>
        </span>
      </div>
      {findOpen && (
        <form
          aria-label="Find in diff"
          onSubmit={(event) => event.preventDefault()}
          className="flex items-center gap-2 border-b border-line px-3 py-1.5"
        >
          <input
            ref={findBox}
            aria-label="Find in diff"
            placeholder="Find in diff"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setAt(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                step(event.shiftKey ? -1 : 1);
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setFindOpen(false);
              }
            }}
            className="min-w-0 flex-1 rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400"
          />
          <span aria-live="polite" className="text-xs text-neutral-700 tabular-nums">
            {query.trim() === ''
              ? ''
              : matches.length === 0
                ? 'No matches'
                : `${Math.min(at, matches.length - 1) + 1} of ${matches.length}`}
          </span>
          <button type="button" aria-label="Previous match" onClick={() => step(-1)} className={TOOL}>
            ↑
          </button>
          <button type="button" aria-label="Next match" onClick={() => step(1)} className={TOOL}>
            ↓
          </button>
          <button type="button" aria-label="Close Find" onClick={() => setFindOpen(false)} className={TOOL}>
            ×
          </button>
        </form>
      )}
      {diff.data?.truncated && (
        <p className="m-0 border-b border-line bg-neutral-100 px-3 py-1.5 text-xs text-neutral-700">
          This preview exceeds the size limit. Changes shown are incomplete.
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <div ref={body} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3">
          {isTurn && checkpoints.isSuccess && turns.length === 0 ? (
            <Note>No completed turns yet.</Note>
          ) : notGit ? (
            <Note>Diffs are unavailable because this Session’s folder is not a git repository.</Note>
          ) : waiting || (isTurn && checkpoints.isPending) ? (
            <Note>{isTurn ? 'Reading the turn’s changes…' : 'Reading the changes…'}</Note>
          ) : diff.isError && !diff.data ? (
            <p role="alert" className="m-0 px-1 text-xs text-accent-700">
              Could not read the changes: {diff.error.message}
            </p>
          ) : files.length === 0 ? (
            <Note>No net changes in this selection.</Note>
          ) : shown.length === 0 ? (
            <p className="m-0 flex flex-wrap items-center gap-2 px-1 text-xs text-neutral-700">
              {testCount} test {testCount === 1 ? 'file' : 'files'} hidden
              <button type="button" onClick={() => setHideTests(false)} className={TOOL}>
                Show test files
              </button>
            </p>
          ) : (
            <ul aria-label="Changed files" className="m-0 flex list-none flex-col gap-2 p-0">
              {shown.map((file, index) => (
                <FileItem
                  key={file.name}
                  eager={index < EAGER_FILES}
                  file={file}
                  collapsed={isCollapsed(file)}
                  layout={layout}
                  wrap={wrap}
                  comments={comments.filter((one) => one.section === section && one.file === file.name)}
                  find={{ query: query.trim(), current: current?.file === file.name ? current.index : null }}
                  onToggle={() => setFold([file.name], !isCollapsed(file))}
                  sessionId={id}
                  request={request}
                  opener={opener}
                  folder={repoId === null ? session.folder : (pickedRepo?.path ?? null)}
                  repoId={repoId}
                  onPreview={onPreview}
                  onComment={(comment) => addReviewComment(id, { ...comment, id: randomId(), section, sectionTitle })}
                  onRemoveComment={(comment) => removeReviewComment(id, comment)}
                />
              ))}
            </ul>
          )}
          {opener.error && (
            <p role="alert" className="m-0 mt-2 px-1 text-xs text-accent-700">
              {opener.error}
            </p>
          )}
        </div>
        {treeOpen && shown.length > 0 && (
          <div className="flex w-[40%] max-w-72 min-w-40 flex-none flex-col">
            <DiffFileTree
              files={shown}
              selected={revealed}
              label={`${sectionTitle} files`}
              onSelect={reveal}
              menu={(name) =>
                fileMenuEntries(
                  opener,
                  { path: name, repoId },
                  {
                    absolute: session.folder ? `${session.folder}/${name}` : null,
                    preview: onPreview ? () => onPreview({ path: name, repoId }) : undefined,
                  },
                )
              }
            />
          </div>
        )}
      </div>
    </aside>
  );
}

/**
 * The turn as the picked folder's checkpoint holds it: the Session's own, or with `repoId` the Opened Repo's at the same
 * ordinal, `missing` when it has none there (the Repo was opened later). The own folder's turn counts the files the
 * Opened Repos' checkpoints changed in `elsewhere`.
 */
function turnIn(row: SessionCheckpoint, repoId: string | null): SessionCheckpoint & { elsewhere: number } {
  if (repoId === null) {
    return { ...row, elsewhere: row.repos.reduce((total, one) => total + one.files.length, 0) };
  }
  const own = row.repos.find((one) => one.repo_id === repoId);
  if (own === undefined) return { ...row, status: 'missing', files: [], additions: 0, deletions: 0, elsewhere: 0 };
  return { ...row, ...own, elsewhere: 0 };
}

function turnDescription(row: SessionCheckpoint & { elsewhere: number }): string {
  if (row.status === 'missing') return 'No checkpoint: not a git repository, opened later, or git refused the save';
  const files = row.files.length;
  const elsewhere = row.elsewhere > 0 ? ` · ${row.elsewhere} more in Opened Repos` : '';
  return `${when(row.created_at)} · ${files} ${files === 1 ? 'file' : 'files'} +${row.additions} −${row.deletions}${elsewhere}`;
}

function commitOptions(
  data: { commits: { sha: string; subject: string; committed_at: string }[]; truncated: boolean } | undefined,
  pending: boolean,
  error: string | null,
): DropdownOption<string>[] {
  const note = (label: string): DropdownOption<string> => ({
    value: `commit-note:${label}`,
    label,
    group: 'Commits',
    disabled: true,
  });
  // A folder that is not a git repository has no commits to list.
  if (error) return error.includes('not a git repository') ? [] : [note(error)];
  if (pending || data === undefined) return [note('Loading commits…')];
  if (data.commits.length === 0) return [note('No commits on this branch.')];
  return [
    ...data.commits.map((commit) => ({
      value: `commit:${commit.sha}`,
      label: commit.subject || commit.sha.slice(0, 7),
      description: `${commit.sha.slice(0, 7)} · ${ago(commit.committed_at)}`,
      group: 'Commits',
    })),
    ...(data.truncated ? [note(`Showing latest ${data.commits.length} commits`)] : []),
  ];
}

function FileItem({
  file,
  collapsed,
  layout,
  wrap,
  comments,
  find,
  sessionId,
  request,
  opener,
  folder,
  repoId,
  onToggle,
  onPreview,
  onComment,
  onRemoveComment,
  eager,
}: {
  file: SessionDiffFile;
  collapsed: boolean;
  layout: 'unified' | 'split';
  wrap: boolean;
  comments: Parameters<typeof DiffFileView>[0]['comments'];
  find: { query: string; current: number | null };
  sessionId: string;
  /** The diff shown, whose new side the hidden lines come from. */
  request: DiffRequest;
  opener: FileOpener;
  /** The folder the file is in, on the console's machine. */
  folder: string | null;
  repoId: string | null;
  onToggle: () => void;
  onPreview?: (target: FileTarget) => void;
  onComment: Parameters<typeof DiffFileView>[0]['onComment'];
  onRemoveComment: (id: string) => void;
  /** Drawn at once, not when a scroll reaches it: the first few files. */
  eager: boolean;
}) {
  // The body draws once a scroll brings it near; until then a box of about its height holds its place, so a long diff
  // opens at once and a fast scroll draws only the files it stops on.
  const item = useRef<HTMLLIElement>(null);
  const [near, setNear] = useState(eager);
  useEffect(() => {
    const node = item.current;
    if (near || !node) return;
    const seen = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setNear(true), {
      rootMargin: '800px 0px',
    });
    seen.observe(node);
    return () => seen.disconnect();
  }, [near]);
  const drawn = near || find.current !== null || comments.length > 0;
  const [wantText, setWantText] = useState(false);
  const fileText = useSessionFile(
    sessionId,
    {
      path: file.name,
      repoId,
      source: request.source,
      commit: request.source === DiffSource.Commit ? request.commit : null,
      turn: request.source === DiffSource.Turn ? request.turn : null,
    },
    wantText && file.status !== SessionDiffStatus.Deleted,
  );
  const context: FileContext | undefined =
    file.status === SessionDiffStatus.Deleted || file.binary
      ? undefined
      : {
          lines: fileText.data?.text == null ? null : fileText.data.text.split('\n'),
          pending: fileText.isFetching,
          error: fileText.isError
            ? fileText.error.message
            : fileText.data && fileText.data.text === null
              ? 'the file is not there at this version'
              : null,
          load: () => setWantText(true),
        };
  const target: FileTarget = { path: file.name, repoId };
  const menu = contextMenuHandlers(`File ${file.name}`, () =>
    fileMenuEntries(opener, target, {
      absolute: folder ? `${folder}/${file.name}` : null,
      preview: onPreview && file.status !== SessionDiffStatus.Deleted ? () => onPreview(target) : undefined,
    }),
  );
  const onOpen = () => {
    const first = file.lines.find((line) => /^@@ /.test(line.text));
    const line = first ? Number(/\+(\d+)/.exec(first.text)?.[1] ?? '') || undefined : undefined;
    opener.openIn({ ...target, ...(line ? { line } : {}) });
  };
  const status = STATUS[file.status];
  const slash = file.name.lastIndexOf('/');
  const dirName = slash === -1 ? '' : file.name.slice(0, slash + 1);
  const baseName = file.name.slice(slash + 1);
  const changed = file.lines.some((line) => line.sign !== ' ');
  const [copied, copy] = useCopy();
  return (
    <li ref={item} data-diff-file={file.name} className="overflow-hidden rounded-md border border-line bg-card">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the header's buttons take the keys; this adds their right-click menu */}
      <div
        className="sticky top-0 z-10 flex w-full items-center gap-2 bg-card px-2.5 py-1.5"
        onContextMenu={menu.onContextMenu}
        onKeyDown={menu.onKeyDown}
      >
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? `Expand ${file.name}` : `Collapse ${file.name}`}
          title={collapsed ? 'Expand diff' : 'Collapse diff'}
          onClick={onToggle}
          className="flex size-5 flex-none cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            aria-hidden
            className={`transition-transform ${collapsed ? '-rotate-90' : ''}`}
          >
            <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        <span aria-hidden className={`w-3 flex-none font-mono text-xs font-semibold ${status.tone}`}>
          {status.letter}
        </span>
        <button
          type="button"
          title={
            file.old_name ? `${file.old_name} → ${file.name}. Open in the editor.` : `Open ${file.name} in the editor`
          }
          aria-label={`Open ${file.name}, ${status.word}, in the editor`}
          onClick={onOpen}
          className="flex min-w-16 flex-1 cursor-pointer truncate border-0 bg-transparent p-0 text-left font-mono text-xs hover:underline"
        >
          <span className="truncate text-neutral-700">{dirName}</span>
          <span className="flex-none text-text">{baseName}</span>
        </button>
        <button
          type="button"
          aria-label={copied === 'copied' ? 'Path copied' : `Copy the path ${file.name}`}
          title="Copy path"
          onClick={() => copy(file.name)}
          className="flex flex-none cursor-pointer items-center border-0 bg-transparent p-0.5 text-neutral-600 hover:text-text"
        >
          <CopyIcon />
        </button>
        <DiffStat additions={file.additions} deletions={file.deletions} />
      </div>
      {!collapsed && (
        <div className="border-t border-line">
          {file.binary ? (
            <Note>Binary file, not shown.</Note>
          ) : !changed && file.lines.length === 0 ? (
            <Note>
              {file.status === SessionDiffStatus.Renamed
                ? `Renamed from ${file.old_name}, no change inside.`
                : file.truncated
                  ? 'Too big to show.'
                  : 'Empty file.'}
            </Note>
          ) : !drawn ? (
            <div aria-busy="true" data-diff-pending="" style={{ height: Math.min(file.lines.length, 400) * 20 }}>
              <span className="sr-only">The changes show when a scroll reaches them.</span>
            </div>
          ) : (
            <DiffFileView
              file={file}
              layout={layout}
              wrap={wrap}
              comments={comments}
              find={find}
              context={context}
              onComment={onComment}
              onRemoveComment={onRemoveComment}
            />
          )}
          {file.truncated && file.lines.length > 0 && (
            <Note>Cut here: the rest of this file's changes are not shown.</Note>
          )}
        </div>
      )}
    </li>
  );
}

/** Files drawn as the panel opens; the rest draw as a scroll reaches them. */
const EAGER_FILES = 8;

function Note({ children }: { children: string }) {
  return <p className="m-0 px-3 py-2 text-xs text-neutral-700">{children}</p>;
}

const TOOL =
  'cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text disabled:cursor-default disabled:opacity-60';
const PRESSED = 'bg-neutral-200 text-text';
