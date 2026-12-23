import {
  AGENT_NAME,
  IMPORT_AGENTS,
  type ImportAgent,
  type PastConversation,
  type PastProject,
  type WelcomeImportResult,
} from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AGENT_BRAND, BrandIcon } from '../components/ui/brand-icon';
import { Button, Spinner } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { useConversationImport, usePastWork } from '../lib/welcome-queries';
import { sessionPath } from '../workspace/links';
import { ImportSummary } from './welcome-page';

type AgentFilter = 'all' | ImportAgent;

const keyOf = (one: Pick<PastConversation, 'agent' | 'id'>) => `${one.agent}:${one.id}`;

function when(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ''
    : at.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** A folder's conversations the filter and search keep, newest first as the server sends them. */
function shownIn(project: PastProject, agent: AgentFilter, query: string): PastConversation[] {
  const words = query.trim().toLowerCase();
  return project.conversations.filter(
    (one) =>
      (agent === 'all' || one.agent === agent) &&
      (words === '' ||
        one.title.toLowerCase().includes(words) ||
        project.name.toLowerCase().includes(words) ||
        (one.branch ?? '').toLowerCase().includes(words)),
  );
}

function ConversationRow({
  one,
  picked,
  onPick,
}: {
  one: PastConversation;
  picked: boolean;
  onPick: (on: boolean) => void;
}) {
  return (
    <li className="flex items-center gap-3 border-t border-line px-4 py-2">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
        <Checkbox
          checked={one.session_id !== null || picked}
          disabled={one.session_id !== null}
          onChange={onPick}
          label={`Import ${one.title}`}
        />
        <BrandIcon brand={AGENT_BRAND[one.agent]} size="xs" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px]">{one.title}</span>
          <span className="block truncate text-[11px] text-neutral-700">
            {[AGENT_NAME[one.agent], one.branch, when(one.last_active_at)].filter(Boolean).join(' · ')}
          </span>
        </span>
      </label>
      {one.session_id !== null && (
        <Link to={sessionPath(one.session_id)} className="flex-none text-xs text-accent-700">
          Open Session
        </Link>
      )}
    </li>
  );
}

/**
 * The picker for past Claude Code and Codex conversations on this machine, one by one: each picked conversation becomes
 * a Session in its folder's Repo and its next message carries it on. Welcome brings in whole folders; this page picks
 * within them. The CLIs' own files are copied, never changed.
 */
export function HistoryImportPage() {
  const work = usePastWork();
  const run = useConversationImport();
  const [agent, setAgent] = useState<AgentFilter>('all');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<WelcomeImportResult | null>(null);
  useEffect(() => {
    document.title = 'Import history · Ops Console';
  }, []);

  if (work.isPending) return <Empty>Looking for past conversations…</Empty>;
  if (work.isError) {
    return (
      <div className="flex items-center gap-3 p-8 text-[13px]">
        <span role="alert">Could not read the agents' history.</span>
        <Button className="px-3 py-1 text-xs" onClick={() => void work.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const projects = work.data.projects
    .filter((project) => project.exists && project.git)
    .map((project) => ({ project, shown: shownIn(project, agent, query) }))
    .filter((one) => one.shown.length > 0);
  const open = projects.flatMap(({ shown }) => shown.filter((one) => one.session_id === null));
  const set = (keys: string[], on: boolean) => {
    const next = new Set(picked);
    for (const key of keys) {
      if (on) next.add(key);
      else next.delete(key);
    }
    setPicked(next);
  };
  const found = work.data.agents.filter((one) => one.found);
  const total = picked.size;

  return (
    <div className="mx-auto w-full max-w-220 self-start px-8 py-8">
      <p className="mt-0 mb-4 text-[13px] text-neutral-700">
        {found.length === 0
          ? 'Neither Claude Code nor Codex has worked on this machine yet.'
          : `Conversations from ${found.map((one) => AGENT_NAME[one.agent]).join(' and ')} in git folders. Each one you pick becomes a Session in its folder's Repo, and a message there carries it on.`}
      </p>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Segmented<AgentFilter>
          label="Agent"
          hideLabel
          options={[
            { value: 'all', label: 'All' },
            ...IMPORT_AGENTS.map((one) => ({ value: one, label: AGENT_NAME[one] })),
          ]}
          value={agent}
          onChange={setAgent}
        />
        <input
          type="search"
          aria-label="Search past conversations"
          placeholder="Search by title, folder or branch"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="min-w-60 flex-1 rounded-lg border border-line bg-card px-3 py-1.5 text-[13px] text-text"
        />
        <Button className="px-2 py-1 text-xs" variant="plain" onClick={() => set(open.map(keyOf), true)}>
          Select all shown
        </Button>
        <Button className="px-2 py-1 text-xs" variant="plain" onClick={() => setPicked(new Set())}>
          Select none
        </Button>
      </div>
      {projects.length === 0 ? (
        <Empty>{query || agent !== 'all' ? 'No conversation matches.' : 'No past conversations in git folders.'}</Empty>
      ) : (
        <ul aria-label="Past conversations" className="m-0 flex list-none flex-col gap-3 p-0">
          {projects.map(({ project, shown }) => {
            const left = shown.filter((one) => one.session_id === null).map(keyOf);
            const count = left.filter((key) => picked.has(key)).length;
            return (
              <li key={project.path} className="overflow-hidden rounded-xl border border-line bg-card">
                <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5">
                  <Checkbox
                    checked={left.length > 0 && count === left.length}
                    indeterminate={count > 0 && count < left.length}
                    disabled={left.length === 0}
                    onChange={(on) => set(left, on)}
                    label={`Import every conversation in ${project.name}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold">{project.name}</span>
                    <span className="block truncate font-mono text-[11px] text-neutral-700" title={project.path}>
                      {project.path}
                    </span>
                  </span>
                  <span className="flex-none text-xs text-neutral-700">
                    {project.repo_id === null ? 'Becomes a Repo' : 'Repo'}
                  </span>
                </label>
                <ul aria-label={`Conversations in ${project.name}`} className="m-0 list-none p-0">
                  {shown.map((one) => (
                    <ConversationRow
                      key={keyOf(one)}
                      one={one}
                      picked={picked.has(keyOf(one))}
                      onPick={(on) => set([keyOf(one)], on)}
                    />
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
      <div className="sticky bottom-0 mt-4 flex items-center gap-3 border-t border-line bg-bg py-3">
        <span className="text-[13px] text-neutral-700">{total} selected</span>
        <span className="flex-1" />
        <Button
          variant="primary"
          disabled={total === 0 || run.isPending}
          onClick={() =>
            run.mutate(
              {
                conversations: [...picked].map((key) => {
                  const at = key.indexOf(':');
                  return { agent: key.slice(0, at) as ImportAgent, id: key.slice(at + 1) };
                }),
              },
              {
                onSuccess: (done) => {
                  setPicked(new Set());
                  setResult(done);
                },
              },
            )
          }
        >
          {run.isPending && <Spinner />}
          Import {total} conversation{total === 1 ? '' : 's'}
        </Button>
      </div>
      {run.error && (
        <p role="alert" className="mt-2 text-xs text-accent-700">
          {run.error.message}
        </p>
      )}
      {result && <ImportSummary result={result} />}
    </div>
  );
}
