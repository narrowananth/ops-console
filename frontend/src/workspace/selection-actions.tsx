import type { KeybindingCommand } from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { consoleRect } from '../app/ui-store';
import { useCommand } from '../keybindings/commands';

/** What the operator selected in one agent reply, and where. */
export type ReplySelection = { text: string; messageId: string };

export type SelectionAction = {
  label: string;
  title: string;
  run: (selection: ReplySelection) => void;
  /** The shortcut that runs it while the toolbar shows. */
  command?: KeybindingCommand;
};

/** The agent reply that holds both ends of the selection, or null. */
function replyOf(selection: Selection, container: HTMLElement): HTMLElement | null {
  const at = (node: Node | null) =>
    (node instanceof Element ? node : (node?.parentElement ?? null))?.closest<HTMLElement>('li[data-role="agent"]') ??
    null;
  const start = at(selection.anchorNode);
  if (start === null || start !== at(selection.focusNode) || !container.contains(start)) return null;
  return start;
}

/**
 * The toolbar beside text selected in an agent reply (t3code's selection toolbar): Cite, and Ask in side chat. It shows
 * while the selection lies in one reply of `container`, and keeps the selection when a button is pressed.
 */
export function SelectionActions({
  container,
  actions,
}: {
  container: HTMLElement | null;
  actions: SelectionAction[];
}) {
  const [shown, setShown] = useState<{ selection: ReplySelection; top: number; left: number } | null>(null);
  useEffect(() => {
    if (container === null) return;
    const read = () => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return setShown(null);
      const reply = replyOf(selection, container);
      const text = selection.toString().trim();
      const messageId = reply?.dataset.messageId;
      if (!reply || !messageId || text === '') return setShown(null);
      const rect = consoleRect(selection.getRangeAt(0).getBoundingClientRect());
      setShown({ selection: { text, messageId }, top: Math.max(4, rect.top - 40), left: rect.left + rect.width / 2 });
    };
    document.addEventListener('selectionchange', read);
    container.addEventListener('scroll', read, true);
    return () => {
      document.removeEventListener('selectionchange', read);
      container.removeEventListener('scroll', read, true);
    };
  }, [container]);
  const runAction = (action: SelectionAction, selection: ReplySelection) => {
    action.run(selection);
    document.getSelection()?.removeAllRanges();
    setShown(null);
  };
  const cite = actions.find((action) => action.command === 'chat.citeSelection');
  useCommand('chat.citeSelection', shown && cite ? () => runAction(cite, shown.selection) : null);
  if (shown === null || actions.length === 0) return null;
  return createPortal(
    <div
      role="toolbar"
      aria-label="Selected text"
      style={{ position: 'fixed', top: shown.top, left: shown.left, transform: 'translateX(-50%)' }}
      className="z-50 flex items-center gap-0.5 rounded-lg border border-line bg-popover p-0.5 shadow-lg"
    >
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          title={action.title}
          // The selection stays while the button is pressed.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => runAction(action, shown.selection)}
          className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-text hover:bg-neutral-200"
        >
          {action.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
