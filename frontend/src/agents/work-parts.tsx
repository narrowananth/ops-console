import { type Part, TodoStatus } from '@ops-console/shared';

type TodosPart = Extract<Part, { kind: 'todos' }>;
type BackgroundPart = Extract<Part, { kind: 'background' }>;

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
