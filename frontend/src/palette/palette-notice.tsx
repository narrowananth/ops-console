import { useEffect } from 'react';
import { create } from 'zustand';

/** How long a notice stays. */
const NOTICE_MS = 4000;

type Notice = { key: number; text: string; error: boolean };

const useNotice = create<{ notice: Notice | null }>(() => ({ notice: null }));

/** A line at the foot of the window after a palette command: what it copied, or why it could not run. */
export function showPaletteNotice(text: string, error = false): void {
  useNotice.setState((now) => ({ notice: { key: (now.notice?.key ?? 0) + 1, text, error } }));
}

export function PaletteNotice() {
  const notice = useNotice((state) => state.notice);
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => {
      if (useNotice.getState().notice?.key === notice.key) useNotice.setState({ notice: null });
    }, NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  if (notice === null) return null;
  return (
    <div
      role={notice.error ? 'alert' : 'status'}
      className={`fixed bottom-4 left-1/2 z-70 max-w-[min(32rem,90vw)] -translate-x-1/2 wrap-anywhere rounded-lg border border-line bg-popover px-3 py-2 text-xs shadow-lg ${notice.error ? 'text-accent-700' : 'text-text'}`}
    >
      {notice.text}
    </div>
  );
}
