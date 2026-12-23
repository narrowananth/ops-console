import type { ReactNode } from 'react';
import { create } from 'zustand';
import { ConfirmDialog } from './confirm-dialog';

type Ask = { title: string; body: ReactNode; action: string; answer: (yes: boolean) => void };

const useAskStore = create<{ ask: Ask | null; set: (ask: Ask | null) => void }>((set) => ({
  ask: null,
  set: (ask) => set({ ask }),
}));

/**
 * Asks before an action, from anywhere: a hook, a command, a key. Resolves true on the action, false on Cancel. A
 * second ask while one is open answers the first with false.
 */
export function askFirst(question: { title: string; body: ReactNode; action: string }): Promise<boolean> {
  return new Promise((resolve) => {
    const store = useAskStore.getState();
    store.ask?.answer(false);
    store.set({
      ...question,
      answer: (yes) => {
        useAskStore.getState().set(null);
        resolve(yes);
      },
    });
  });
}

/** The one dialog `askFirst` opens, drawn over the page. */
export function AskFirstLayer() {
  const ask = useAskStore((state) => state.ask);
  if (ask === null) return null;
  return (
    <ConfirmDialog
      title={ask.title}
      action={ask.action}
      onConfirm={() => ask.answer(true)}
      onCancel={() => ask.answer(false)}
    >
      {ask.body}
    </ConfirmDialog>
  );
}
