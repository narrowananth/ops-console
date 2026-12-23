import { type Message, type Part, TodoStatus } from '@ops-console/shared';
import { useMemo, useState } from 'react';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import { TodoList } from './work-parts';

type TodosPart = Extract<Part, { kind: 'todos' }>;

/** The agent's latest todo list in the conversation; null when it never kept one. */
export function latestTodos(messages: readonly Message[]): TodosPart | null {
  for (let at = messages.length - 1; at >= 0; at--) {
    const parts = messages[at]?.parts ?? [];
    for (let index = parts.length - 1; index >= 0; index--) {
      const part = parts[index];
      if (part?.kind === 'todos') return part;
    }
  }
  return null;
}

/**
 * The agent's todo list as its last update left it, above the composer, so the plan stays in sight while the
 * conversation scrolls. Folded, it names the step in progress. Hidden once every step is done.
 */
export function TodoPanel({ messages }: { messages: readonly Message[] }) {
  const todos = useMemo(() => latestTodos(messages), [messages]);
  const [open, setOpen] = useState(false);
  const shortcut = useShortcutLabel('todos.toggle');
  const live = todos?.items.some((item) => item.status !== TodoStatus.Completed) ? todos : null;
  useCommand('todos.toggle', live ? () => setOpen((now) => !now) : null);
  if (live === null) return null;
  const done = live.items.filter((item) => item.status === TodoStatus.Completed).length;
  const current = live.items.find((item) => item.status === TodoStatus.InProgress);
  return (
    <div className="w-full px-6 pb-2">
      {open ? (
        <div className="flex flex-col gap-1">
          <TodoList items={live.items} label="Agent's todo list" />
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="self-end rounded-md px-2 py-0.5 text-xs text-neutral-700 hover:bg-neutral-100"
          >
            Hide{shortcut ? ` (${shortcut})` : ''}
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={false}
          aria-label="Show the agent's todo list"
          onClick={() => setOpen(true)}
          className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-left text-xs hover:bg-neutral-100"
        >
          <span className="flex-none font-semibold tracking-wide text-neutral-700 uppercase">Todo</span>
          <span className="flex-none font-mono text-neutral-700">
            {done}/{live.items.length}
          </span>
          <span className="min-w-0 truncate text-text">{current?.text ?? 'Next step pending'}</span>
          {shortcut && <span className="ml-auto flex-none font-mono text-neutral-600">{shortcut}</span>}
        </button>
      )}
    </div>
  );
}
