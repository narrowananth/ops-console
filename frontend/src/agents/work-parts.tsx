import { type Part, TodoStatus } from '@ops-console/shared';

type TodosPart = Extract<Part, { kind: 'todos' }>;
type BackgroundPart = Extract<Part, { kind: 'background' }>;
type WorkflowPart = Extract<Part, { kind: 'workflow' }>;

const MARK: Record<TodoStatus, string> = {
  [TodoStatus.Pending]: '○',
  [TodoStatus.InProgress]: '◐',
  [TodoStatus.Completed]: '●',
};

const STATUS_WORD: Record<TodoStatus, string> = {
  [TodoStatus.Pending]: 'to do',
  [TodoStatus.InProgress]: 'in progress',
  [TodoStatus.Completed]: 'done',
};

/** The agent's todo list as one update left it: each step with its mark, the step in progress in bold. */
export function TodoList({ items, label = 'Todo list' }: { items: TodosPart['items']; label?: string }) {
  const done = items.filter((item) => item.status === TodoStatus.Completed).length;
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5"
    >
      <span className="text-xs font-semibold tracking-wide text-neutral-700 uppercase">
        {label} · {done} of {items.length} done
      </span>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]">
        {items.map((item, at) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: two steps may share their words; the list is redrawn whole
            key={at}
            aria-label={`${item.text}: ${STATUS_WORD[item.status]}`}
            className={`flex items-start gap-2 ${item.status === TodoStatus.Completed ? 'text-neutral-600 line-through' : 'text-text'} ${item.status === TodoStatus.InProgress ? 'font-semibold' : ''}`}
          >
            <span aria-hidden className="flex-none font-mono text-accent-700">
              {MARK[item.status]}
            </span>
            <span className="min-w-0">{item.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const BACKGROUND_WORD: Record<BackgroundPart['status'], string> = {
  running: 'running',
  done: 'finished',
  failed: 'failed',
  stopped: 'stopped',
};

/** A shell the agent left running in the background: its command, its state and the end of what it printed. */
export function BackgroundTask({ part }: { part: BackgroundPart }) {
  const running = part.status === 'running';
  return (
    <section
      aria-label={`Background task ${part.command}`}
      className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span className="font-semibold tracking-wide text-neutral-700 uppercase">Background</span>
        <code className="min-w-0 truncate font-mono text-text" title={part.command}>
          {part.command}
        </code>
        <span
          className={`ml-auto flex-none rounded-full px-1.75 font-mono ${running ? 'bg-accent-100 text-accent-700' : part.status === 'failed' ? 'bg-warn/15 text-warn' : 'bg-neutral-200 text-neutral-700'}`}
        >
          {BACKGROUND_WORD[part.status]}
        </span>
      </div>
      {part.output ? (
        <pre
          title="Output so far"
          className="m-0 max-h-60 overflow-auto rounded-md bg-neutral-100 px-2.5 py-2 font-mono text-xs whitespace-pre-wrap text-text"
        >
          {part.output}
        </pre>
      ) : (
        <span className="text-xs text-neutral-700">{running ? 'No output yet.' : 'It printed nothing.'}</span>
      )}
    </section>
  );
}

const AGENT_WORD: Record<WorkflowPart['agents'][number]['state'], string> = {
  queued: 'queued',
  running: 'running',
  completed: 'done',
  failed: 'failed',
};

/** A Claude Code workflow the agent runs: each phase with its agents and their state, as the last report left them. */
export function WorkflowProgress({ part }: { part: WorkflowPart }) {
  const done = part.agents.filter((agent) => agent.state === 'completed').length;
  const groups = [
    ...part.phases.map((phase) => ({
      key: `p${phase.index}`,
      title: phase.title,
      agents: part.agents.filter((agent) => agent.phase === phase.index),
    })),
    {
      key: 'none',
      title: part.phases.length === 0 ? '' : 'Other',
      agents: part.agents.filter((agent) => !part.phases.some((phase) => phase.index === agent.phase)),
    },
  ].filter((group) => group.agents.length > 0);
  return (
    <section
      aria-label={`Workflow ${part.name}`}
      className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span className="font-semibold tracking-wide text-neutral-700 uppercase">Workflow</span>
        <span className="min-w-0 truncate text-text">{part.name}</span>
        <span className="ml-auto flex-none font-mono text-neutral-700">
          {done} of {part.agents.length} agents done
        </span>
        <span
          className={`flex-none rounded-full px-1.75 font-mono ${part.status === 'running' ? 'bg-accent-100 text-accent-700' : part.status === 'failed' ? 'bg-warn/15 text-warn' : 'bg-neutral-200 text-neutral-700'}`}
        >
          {BACKGROUND_WORD[part.status]}
        </span>
      </div>
      {groups.length === 0 ? (
        <span className="text-xs text-neutral-700">No progress reported yet.</span>
      ) : (
        groups.map((group) => (
          <div key={group.key} className="flex flex-col gap-0.5">
            {group.title && <span className="text-xs font-semibold text-neutral-700">{group.title}</span>}
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[13px]">
              {group.agents.map((agent) => (
                <li
                  key={agent.index}
                  aria-label={`${agent.label}: ${AGENT_WORD[agent.state]}`}
                  className="flex min-w-0 items-center gap-2"
                >
                  <span className="min-w-0 truncate text-text">{agent.label}</span>
                  <span
                    className={`ml-auto flex-none font-mono text-xs ${agent.state === 'failed' ? 'text-warn' : agent.state === 'running' ? 'text-accent-700' : 'text-neutral-700'}`}
                  >
                    {AGENT_WORD[agent.state]}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
