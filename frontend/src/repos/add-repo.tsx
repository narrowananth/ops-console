import { type CloneProgress, GitHost, isCloneFolderName, parseCloneAddress, type Repo } from '@ops-console/shared';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { Elapsed } from '../components/ui/elapsed';
import { ChevronIcon, FolderIcon, LinkIcon } from '../components/ui/icons';
import { Hint } from '../components/ui/tip';
import { useCancelClone, useCloneProgress } from '../lib/git-queries';
import { useCloneFolder, useCloneRepo, useImportRepo, usePatchSettings, usePickFolder } from '../lib/queries';
import { randomId } from '../lib/random-id';
import { cloneAdvice } from './clone-advice';
import { tidyPath } from './tidy-path';

const HOST_LABEL: Record<GitHost, string> = {
  [GitHost.Github]: 'GitHub',
  [GitHost.Gitlab]: 'GitLab',
  [GitHost.Bitbucket]: 'Bitbucket',
  [GitHost.AzureDevops]: 'Azure DevOps',
  [GitHost.Forgejo]: 'Forgejo',
  [GitHost.Local]: '',
};

const CHOOSE_PROMPT = 'Choose the folder to clone into';

const AUTH_NOTE =
  'Runs git clone with your own login: your SSH key or git credential helper. It never stops to ask for a password.';

function Tile({ icon, title, hint, children }: { icon: ReactNode; title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-4 rounded-xl border border-line bg-card p-5">
      <div className="flex items-center gap-3">
        <span className="flex size-9 flex-none items-center justify-center rounded-lg bg-accent-100 text-accent">
          {icon}
        </span>
        <h3 className="m-0 flex items-center gap-2 text-[13px] font-extrabold">
          {title} {hint && <Hint text={hint} />}
        </h3>
      </div>
      {children}
    </div>
  );
}

/** The top folder of a git repository on this machine, picked in the Finder's dialog. */
function LocalFolderTile() {
  const importRepo = useImportRepo();
  const pick = usePickFolder();
  const browse = () =>
    pick.mutate(undefined, {
      onSuccess: (chosen) => {
        if (chosen.length > 0) importRepo.mutate(chosen);
      },
    });
  return (
    <Tile icon={<FolderIcon size={18} />} title="Local folder">
      <p className="m-0 text-xs leading-relaxed text-neutral-700">
        The top folder of a git repository on this machine, or a folder that holds several. Hold{' '}
        <kbd className="rounded border border-b-2 border-divider bg-card px-1.5 font-mono text-[11px]">⌘</kbd> to pick
        several at once. Sessions then run in it, on its branches.
      </p>
      <Button
        variant="primary"
        className="self-start"
        disabled={pick.isPending || importRepo.isPending}
        title="Pick the top folder of one git repository or several: ⌘-click to pick more. Sessions then run in them, on their branches."
        onClick={browse}
      >
        {pick.isPending ? 'Waiting for the folder dialog…' : importRepo.isPending ? 'Importing…' : 'Choose folder…'}
      </Button>
      {pick.isError && (
        <div role="alert" className="text-xs text-accent-700">
          {pick.error.message}
        </div>
      )}
      {importRepo.isSuccess && importRepo.data.imported.length > 0 && (
        <div role="status" className="text-xs">
          Imported {importRepo.data.imported.map((repo) => `${repo.name} · branch ${repo.branch}`).join(', ')}
        </div>
      )}
      {importRepo.isSuccess && importRepo.data.ignored.length > 0 && (
        <div role="status" className="text-xs text-neutral-700">
          Left out, as ops-console.json asks: {importRepo.data.ignored.join(', ')}
        </div>
      )}
      {importRepo.isSuccess &&
        importRepo.data.failed.map((failure) => (
          <div key={failure.path} role="alert" className="text-xs text-accent-700">
            {failure.path}: {failure.message}
          </div>
        ))}
    </Tile>
  );
}

/**
 * A repository on a Git host, cloned into the clone folder and imported. The folder is chosen once and kept by the
 * daemon, so every later clone goes there until the operator picks another.
 */
function GitUrlTile() {
  const folder = useCloneFolder();
  const saveFolder = usePatchSettings();
  const pick = usePickFolder();
  const clone = useCloneRepo();
  const stop = useRef<AbortController | null>(null);
  const [url, setUrl] = useState('');
  const [typedName, setTypedName] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [done, setDone] = useState<Repo | null>(null);
  const [movedTo, setMovedTo] = useState<string | null>(null);
  // The running clone's id, git's progress for it, and the address a Retry clones again.
  const [cloneId, setCloneId] = useState<string | null>(null);
  const [progress, setProgress] = useState<CloneProgress | null>(null);
  const [tried, setTried] = useState<{ url: string; name: string | null } | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const cancelClone = useCancelClone();
  useCloneProgress(cloneId, setProgress);

  const typed = url.trim() !== '';
  const address = parseCloneAddress(url);
  const name = typedName ?? (address.ok ? address.name : '');
  const nameOk = address.ok && isCloneFolderName(name);
  const cloning = clone.isPending;
  const failure = clone.isError && !stop.current?.signal.aborted ? clone.error.message : null;
  const advice = failure === null ? null : cloneAdvice(failure);

  const chooseFolder = () =>
    pick.mutate(
      { multiple: false, prompt: CHOOSE_PROMPT },
      {
        onSuccess: (paths) => {
          const chosen = paths[0]?.replace(/\/+$/, '');
          if (!chosen) return;
          saveFolder.mutate({ repos: { clone_folder: chosen } });
          setMovedTo(folder !== null && folder !== chosen ? chosen : null);
          clone.reset();
        },
      },
    );

  const start = (target: { url: string; name: string | null }) => {
    const controller = new AbortController();
    const id = randomId();
    stop.current = controller;
    setDone(null);
    setMovedTo(null);
    setCancelled(false);
    setProgress(null);
    setCloneId(id);
    setTried(target);
    setStartedAt(new Date().toISOString());
    clone.mutate(
      { url: target.url, name: target.name ?? undefined, clone_id: id, signal: controller.signal },
      {
        onSuccess: (repo) => {
          setDone(repo);
          setUrl('');
          setTypedName(null);
          setTried(null);
        },
      },
    );
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!address.ok || !nameOk || folder === null || cloning) return;
    start({ url, name: typedName });
  };

  // The daemon stops git; the request ends with it.
  const cancel = () => {
    if (cloneId !== null) cancelClone.mutate(cloneId);
    stop.current?.abort();
    clone.reset();
    setCancelled(true);
  };

  return (
    <Tile icon={<LinkIcon />} title="Git URL" hint={AUTH_NOTE}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex items-stretch overflow-hidden rounded-xl border border-divider bg-card shadow-sm focus-within:border-accent/60">
          <span className="flex w-11 flex-none items-center justify-center text-neutral-500">
            <LinkIcon />
          </span>
          <input
            aria-label="Repository URL"
            value={url}
            disabled={cloning}
            spellCheck={false}
            autoComplete="off"
            placeholder="https://host/owner/repo  or  git@host:owner/repo.git"
            onChange={(event) => {
              setUrl(event.target.value);
              setTypedName(null);
              setDone(null);
              if (clone.isError) clone.reset();
            }}
            className="h-11 min-w-0 flex-1 border-0 bg-transparent font-mono text-[13px] text-text outline-none placeholder:text-neutral-500 disabled:text-neutral-700"
          />
          {cloning ? (
            // Keys keep React from reusing this element as the submit button: the click would otherwise submit the form
            // once Cancel re-renders, and start the clone again.
            <button
              key="cancel"
              type="button"
              onClick={cancel}
              className="min-w-32 flex-none cursor-pointer border-0 border-l border-divider bg-card px-5 font-heading text-sm font-semibold text-text hover:bg-neutral-200"
            >
              Cancel
            </button>
          ) : (
            <button
              key="clone"
              type="submit"
              disabled={!address.ok || !nameOk || folder === null}
              title={folder === null ? 'Choose a clone folder first' : undefined}
              className="min-w-36 flex-none cursor-pointer border-0 border-l border-accent bg-accent px-5 font-heading text-sm font-semibold text-on-fill hover:bg-accent-600 disabled:cursor-not-allowed disabled:border-neutral-300 disabled:bg-neutral-200 disabled:text-neutral-700"
            >
              Clone &amp; import
            </button>
          )}
        </div>

        {typed &&
          (address.ok ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full bg-accent-100 px-2.5 py-0.5 font-semibold text-accent-700">
                {HOST_LABEL[address.host] || address.hostname}
              </span>
              <span className="rounded-full bg-neutral-200 px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide text-neutral-700 uppercase">
                {address.protocol}
              </span>
              {address.url !== url.trim() && (
                <span className="text-neutral-700">
                  read as <span className="font-mono text-text">{address.url}</span>
                </span>
              )}
            </div>
          ) : (
            <div className="text-xs text-accent-700">{address.reason}</div>
          ))}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-neutral-700">
          <span>{cloning ? 'Cloning into' : 'Clones into'}</span>
          {folder === null ? (
            <button
              type="button"
              onClick={chooseFolder}
              disabled={pick.isPending}
              title="Choose the folder every clone goes into. It is saved, so you choose it once."
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-accent/50 bg-accent-100 px-3 py-1 font-mono text-xs font-bold text-accent-700 hover:bg-accent-200"
            >
              <FolderIcon size={14} />
              {pick.isPending ? 'Waiting for the folder dialog…' : 'Choose a clone folder…'}
            </button>
          ) : (
            <span className="inline-flex max-w-full items-center rounded-lg border border-line bg-neutral-200/40 font-mono text-xs text-text">
              <button
                type="button"
                onClick={chooseFolder}
                disabled={cloning || pick.isPending}
                title="Every clone goes here. Saved on this machine: it stays after restarts and updates until you change it. Click to choose another folder."
                className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-l-lg border-0 bg-transparent px-3 py-1 font-mono text-xs text-text hover:bg-neutral-200 disabled:cursor-default"
              >
                <FolderIcon size={14} />
                <span className="truncate">{tidyPath(folder)}</span>
                <ChevronIcon />
              </button>
              {address.ok && (
                <>
                  <span className="text-neutral-500">/</span>
                  <input
                    aria-label="Folder name"
                    value={name}
                    disabled={cloning}
                    spellCheck={false}
                    size={Math.max(name.length + 2, 8)}
                    onChange={(event) => setTypedName(event.target.value)}
                    className="border-0 bg-transparent py-1 pr-3 pl-1.5 font-mono text-xs text-text outline-none"
                  />
                </>
              )}
            </span>
          )}
          {folder !== null && !cloning && <span className="font-semibold text-ok">✓ Saved</span>}
          {cloning && startedAt && <Elapsed from={startedAt} to={null} running className="font-mono" />}
        </div>
        {folder !== null && !cloning && !movedTo && (
          <p className="m-0 text-xs text-neutral-700">Every clone goes here until you change it.</p>
        )}
        {movedTo && (
          <p role="status" className="m-0 text-xs text-neutral-700">
            Saved. New clones go to <span className="font-mono text-text">{tidyPath(movedTo)}</span>; repos already
            cloned stay where they are.
          </p>
        )}
        {address.ok && typedName !== null && !nameOk && (
          <div className="text-xs text-accent-700">
            A folder name takes letters, digits, dots, dashes and underscores.
          </div>
        )}
      </form>

      {cloning && (
        <div role="status" className="flex flex-col gap-2.5 text-xs">
          <span className="flex items-center gap-2">
            <Spinner /> Cloning {tried?.url ?? url}…
            {progress && (
              <span className="ml-auto font-mono text-neutral-700">
                {progress.phase} {progress.percent}%
              </span>
            )}
          </span>
          <div
            role="progressbar"
            aria-label="Clone progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress?.percent ?? 0}
            className="h-1 overflow-hidden rounded-full bg-neutral-300"
          >
            {progress ? (
              <div
                className="h-full rounded-full bg-accent transition-[width]"
                style={{ width: `${progress.percent}%` }}
              />
            ) : (
              <div className="h-full w-2/5 animate-pulse rounded-full bg-accent" />
            )}
          </div>
        </div>
      )}
      {cancelled && !cloning && (
        <div role="status" className="flex items-center gap-2 text-xs text-neutral-700">
          Clone cancelled. Nothing was imported.
          {tried && (
            <Button className="px-2 py-0.5 text-xs" onClick={() => start(tried)}>
              Retry
            </Button>
          )}
        </div>
      )}
      {failure !== null && (
        <div
          role="alert"
          className="flex flex-col gap-1.5 rounded-xl border border-accent/30 bg-accent-100 px-4 py-3 text-xs"
        >
          <span className="font-semibold text-accent-700">{failure}</span>
          {advice && <span className="text-neutral-800">{advice}</span>}
          {tried && (
            <span>
              <Button className="px-2 py-0.5 text-xs" onClick={() => start(tried)}>
                Retry
              </Button>
            </span>
          )}
        </div>
      )}
      {saveFolder.error && (
        <div role="alert" className="text-xs text-accent-700">
          {saveFolder.error.message}
        </div>
      )}
      {pick.isError && (
        <div role="alert" className="text-xs text-accent-700">
          {pick.error.message}
        </div>
      )}
      {done && (
        <div role="status" className="flex items-center gap-2 text-xs">
          <span
            aria-hidden
            className="flex size-4 flex-none items-center justify-center rounded-full bg-ok text-[10px] font-extrabold text-on-fill"
          >
            ✓
          </span>
          <span>
            Cloned and imported <strong className="font-mono">{done.name}</strong> · branch{' '}
            <span className="font-mono">{done.branch}</span> · <span className="font-mono">{tidyPath(done.path)}</span>
          </span>
        </div>
      )}
    </Tile>
  );
}

/** The two ways to bring a repository in: a folder already on this machine, or an address on a Git host. */
export function AddRepo() {
  return (
    <section aria-label="Add a repo" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="m-0 text-[15px] font-extrabold tracking-tight">Add a repo</h2>
        <p className="m-0 text-xs text-neutral-700">A folder on this machine, or an address on a Git host</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-[5fr_7fr]">
        <LocalFolderTile />
        <GitUrlTile />
      </div>
    </section>
  );
}
