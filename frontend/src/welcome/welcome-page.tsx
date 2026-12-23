import { AGENT_NAME, type PastProject, RUNNABLE_AGENTS, type WelcomeImportResult } from '@ops-console/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { AddAccountGrid, ProviderSignInDialog, type SignInDialogState } from '../agents/agent-sign-in';
import { SignInLinkDialog } from '../agents/sign-in-link-dialog';
import { accountName } from '../components/ui/account-badge';
import { AGENT_BRAND, BrandIcon } from '../components/ui/brand-icon';
import { Button, Spinner } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { Empty } from '../components/ui/empty';
import { Toggle } from '../components/ui/toggle';
import { useAgentAccounts, useCliProxy } from '../lib/queries';
import { useStored } from '../lib/remember';
import { useCompleteWelcome, usePastWork, useWelcomeImport } from '../lib/welcome-queries';

/** The folders ticked for import, kept while Welcome is open across reloads; null until the operator changes the pick. */
const PICK_KEY = 'welcome:picked';
const pickSchema = z.array(z.string()).nullable();
const CONVERSATIONS_KEY = 'welcome:conversations';

function when(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ''
    : at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Step 1: the agents' accounts, with the same sign-in cards Settings › Accounts has. */
function AgentsStep() {
  const accounts = useAgentAccounts(true);
  const hub = useCliProxy(true);
  const [linkFor, setLinkFor] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<SignInDialogState | null>(null);
  const closeSignIn = useCallback(() => setSignIn(null), []);
  if (accounts.isPending) return <Empty>Loading agents…</Empty>;
  if (accounts.isError) return <p role="alert">Could not load the agent accounts.</p>;
  const list = accounts.data.data;
  const ready = list.filter((account) => account.signed_in && RUNNABLE_AGENTS.includes(account.agent));
  return (
    <div>
      {ready.length > 0 ? (
        <ul aria-label="Signed-in accounts" className="m-0 mb-5 flex list-none flex-wrap gap-2 p-0">
          {ready.map((account) => (
            <li
              key={account.id}
              className="flex items-center gap-2 rounded-lg border border-line bg-card px-3 py-1.5 text-[13px]"
            >
              <BrandIcon brand={AGENT_BRAND[account.agent]} size="xs" />
              <span className="font-semibold">{AGENT_NAME[account.agent]}</span>
              <span className="text-neutral-700">{accountName(account)}</span>
              <span className="text-xs text-ok">Ready</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-0 mb-5 text-[13px] text-neutral-700">
          No agent is signed in yet. Sign in to one below, or start without one and add it later in Settings › Accounts.
        </p>
      )}
      <AddAccountGrid
        list={list}
        proxied={hub.data?.data.enabled ?? false}
        onClaudeLink={setLinkFor}
        onDialog={setSignIn}
      />
      {signIn !== null && <ProviderSignInDialog state={signIn} list={list} onState={setSignIn} onClose={closeSignIn} />}
      {linkFor !== null && (
        <SignInLinkDialog
          accountId={linkFor}
          account={list.find((account) => account.id === linkFor)}
          onClose={() => setLinkFor(null)}
        />
      )}
    </div>
  );
}

function ProjectRow({
  project,
  picked,
  onPick,
}: {
  project: PastProject;
  picked: boolean;
  onPick: (on: boolean) => void;
}) {
  const imported = project.repo_id !== null;
  const waiting = project.conversations.filter((one) => one.session_id === null).length;
  const usable = project.exists && project.git;
  const note = !project.exists
    ? 'Folder is gone'
    : !project.git
      ? 'Not a git repository'
      : imported
        ? waiting > 0
          ? `Imported Repo; ${waiting} conversation${waiting === 1 ? '' : 's'} to bring in`
          : 'Imported'
        : null;
  return (
    <li className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
        <Checkbox
          checked={picked}
          disabled={!usable || (imported && waiting === 0)}
          onChange={onPick}
          label={`Import ${project.name}`}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold">{project.name}</span>
          <span className="block truncate font-mono text-[11px] text-neutral-700" title={project.path}>
            {project.path}
          </span>
        </span>
      </label>
      <span className="flex-none text-right text-xs text-neutral-700">
        <span className="block">
          {project.conversations.length} conversation{project.conversations.length === 1 ? '' : 's'}
        </span>
        <span className="block">{note ?? `Last ${when(project.last_active_at)}`}</span>
      </span>
    </li>
  );
}

/** A folder that can still bring something in: a git folder not yet a Repo, or a Repo with conversations left. */
const importable = (project: PastProject) =>
  project.exists &&
  project.git &&
  (project.repo_id === null || project.conversations.some((one) => one.session_id === null));

/** Step 2: the folders the agent CLIs worked in, ticked to become Repos, with their conversations as Sessions. */
function ProjectsStep({ onImported }: { onImported: (result: WelcomeImportResult) => void }) {
  const work = usePastWork();
  const run = useWelcomeImport();
  const [stored, setPicked] = useStored(PICK_KEY, pickSchema, null);
  const [conversations, setConversations] = useStored(CONVERSATIONS_KEY, z.boolean(), true);
  const projects = work.data?.projects ?? [];
  const defaults = useMemo(
    () => projects.filter((one) => one.recent && one.repo_id === null && importable(one)).map((one) => one.path),
    [projects],
  );
  const picked = new Set(
    (stored ?? defaults).filter((path) => projects.some((one) => one.path === path && importable(one))),
  );
  const toggle = (path: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(path);
    else next.delete(path);
    setPicked([...next]);
  };
  const shown = projects.filter((one) => one.exists);

  if (work.isPending) return <Empty>Looking for your past work…</Empty>;
  if (work.isError) {
    return (
      <div className="flex items-center gap-3 text-[13px]">
        <span role="alert">Could not read the agents' past work.</span>
        <Button className="px-3 py-1 text-xs" onClick={() => void work.refetch()}>
          Retry
        </Button>
      </div>
    );
  }
  const found = work.data.agents.filter((one) => one.found);
  return (
    <div>
      <p className="mt-0 mb-3 text-[13px] text-neutral-700">
        {found.length === 0
          ? 'Neither Claude Code nor Codex has worked on this machine yet.'
          : `Found in ${found.map((one) => AGENT_NAME[one.agent]).join(' and ')}'s history. Folders with recent work are ticked.`}
      </p>
      {shown.length > 0 && (
        <>
          <div className="mb-2 flex items-center gap-3 px-1 text-xs">
            <Button
              className="px-2 py-0.5 text-xs"
              variant="plain"
              onClick={() => setPicked(shown.filter(importable).map((one) => one.path))}
            >
              Select all
            </Button>
            <Button className="px-2 py-0.5 text-xs" variant="plain" onClick={() => setPicked([])}>
              Select none
            </Button>
            <span className="flex-1" />
            <span className="text-neutral-700">{picked.size} selected</span>
          </div>
          <ul
            aria-label="Past projects"
            className="m-0 max-h-96 list-none overflow-auto rounded-xl border border-line bg-card p-0"
          >
            {shown.map((project) => (
              <ProjectRow
                key={project.path}
                project={project}
                picked={picked.has(project.path)}
                onPick={(on) => toggle(project.path, on)}
              />
            ))}
          </ul>
          <div className="mt-4 flex items-center gap-4">
            <Toggle
              checked={conversations}
              onChange={setConversations}
              label="Bring in past conversations as Sessions"
              title="Each conversation becomes a Session in its Repo folder; a message there carries it on"
            />
            <span className="text-[13px]">Bring in past conversations as Sessions</span>
            <span className="flex-1" />
            <Button
              variant="primary"
              disabled={picked.size === 0 || run.isPending}
              onClick={() =>
                run.mutate(
                  { paths: [...picked], conversations },
                  {
                    onSuccess: (result) => {
                      setPicked([]);
                      onImported(result);
                    },
                  },
                )
              }
            >
              {run.isPending && <Spinner />}
              Import {picked.size} folder{picked.size === 1 ? '' : 's'}
            </Button>
          </div>
          {run.error && (
            <p role="alert" className="mt-2 text-xs text-accent-700">
              {run.error.message}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function ImportSummary({ result }: { result: WelcomeImportResult }) {
  return (
    <div role="status" className="mt-4 rounded-lg border border-line bg-bg px-4 py-3 text-[13px]">
      <div className="font-semibold">
        Imported {result.repos} Repo{result.repos === 1 ? '' : 's'} and {result.sessions} Session
        {result.sessions === 1 ? '' : 's'}.
      </div>
      {result.skipped.length > 0 && (
        <ul className="m-0 mt-1 list-none p-0 text-xs text-neutral-700">
          {result.skipped.map((one) => (
            <li key={`${one.path}:${one.reason}`}>
              <span className="font-mono">{one.path}</span>: {one.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Step({ n, title, sub, children }: { n: number; title: string; sub: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="mb-10">
      <div className="mb-4 flex items-baseline gap-3">
        <span className="flex size-6 flex-none items-center justify-center rounded-full bg-accent text-xs font-bold text-on-fill">
          {n}
        </span>
        <div>
          <h2 className="m-0 text-[17px]">{title}</h2>
          <p className="mt-1 mb-0 text-xs text-neutral-700">{sub}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

/**
 * Welcome, as t3code's first-run page: sign in to an agent, bring in the folders Claude Code and Codex worked in as
 * Repos with their past conversations as Sessions, then start. A fresh console opens here; Settings › About reopens it.
 */
export function WelcomePage() {
  const navigate = useNavigate();
  const complete = useCompleteWelcome();
  const [result, setResult] = useState<WelcomeImportResult | null>(null);
  const finish = (to: string) => complete.mutate(undefined, { onSettled: () => navigate(to) });
  useEffect(() => {
    document.title = 'Welcome · Ops Console';
  }, []);
  return (
    <div className="mx-auto w-full max-w-200 self-start px-8 py-10">
      <header className="mb-10">
        <h2 className="m-0 text-2xl">Welcome to Ops Console</h2>
        <p className="mt-2 mb-0 text-[13px] text-neutral-700">
          Three steps: an agent to run, your projects, and your past work with them. Each one can wait.
        </p>
      </header>
      <Step n={1} title="Sign in to an agent" sub="Sessions run on your own agent accounts.">
        <AgentsStep />
      </Step>
      <Step
        n={2}
        title="Bring in your projects"
        sub="The folders Claude Code and Codex worked in become Repos. Nothing in their own history changes."
      >
        <ProjectsStep onImported={setResult} />
        {result && <ImportSummary result={result} />}
        <p className="mt-3 mb-0 text-xs text-neutral-700">
          To pick conversations one by one, open{' '}
          <Link to="/import-history" className="text-accent-700">
            Import history
          </Link>
          .
        </p>
      </Step>
      <Step n={3} title="Start" sub="Settings › About opens this page again.">
        <div className="flex items-center gap-3">
          <Button variant="primary" disabled={complete.isPending} onClick={() => finish('/sessions')}>
            Open Sessions
          </Button>
          <Button variant="plain" disabled={complete.isPending} onClick={() => finish('/sessions')}>
            Skip for now
          </Button>
        </div>
      </Step>
    </div>
  );
}
