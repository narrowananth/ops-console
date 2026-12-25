import { useEffect, useRef } from 'react';
import { create } from 'zustand';

export type ToastTone = 'success' | 'warning' | 'error';

export type NotificationToast = {
  id: number;
  /** The Session it is about: opening that Session closes it. Null for a notice about the console itself. */
  sessionId: string | null;
  tone: ToastTone;
  title: string;
  description: string;
  action: { label: string; run: () => void };
};

/** How long a toast stays when the pointer is not on it, as t3code's toasts. */
export const TOAST_MS = 5_000;

type ToastStore = {
  toasts: NotificationToast[];
  add: (toast: Omit<NotificationToast, 'id'>) => number;
  close: (id: number) => void;
  /** Closes every toast whose Session `match` picks. */
  closeWhere: (match: (sessionId: string) => boolean) => void;
};

let next = 1;

export const useNotificationToasts = create<ToastStore>((set) => ({
  toasts: [],
  add: (toast) => {
    const id = next++;
    set((state) => ({ toasts: [...state.toasts, { ...toast, id }] }));
    return id;
  },
  close: (id) => set((state) => ({ toasts: state.toasts.filter((one) => one.id !== id) })),
  closeWhere: (match) =>
    set((state) => ({ toasts: state.toasts.filter((one) => one.sessionId === null || !match(one.sessionId)) })),
}));

const TONE: Record<ToastTone, { dot: string; icon: string }> = {
  success: { dot: 'text-ok', icon: 'M20 6 9 17l-5-5' },
  warning: { dot: 'text-warn', icon: 'M12 8v5M12 16h.01' },
  error: { dot: 'text-accent', icon: 'M12 8v5M12 16h.01' },
};

/** One toast: it leaves after five seconds, or waits while the pointer or the focus is on it. */
function Toast({ toast }: { toast: NotificationToast }) {
  const close = useNotificationToasts((state) => state.close);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hold = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const wait = () => {
    hold();
    timer.current = setTimeout(() => close(toast.id), TOAST_MS);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the timer starts once, when the toast shows.
  useEffect(() => {
    wait();
    return hold;
  }, []);
  const tone = TONE[toast.tone];
  return (
    <li
      onPointerEnter={hold}
      onPointerLeave={wait}
      onFocus={hold}
      onBlur={wait}
      className="pointer-events-auto flex w-80 items-start gap-2.5 rounded-lg border border-divider bg-card px-3.5 py-3 text-[13px] text-text shadow-lg motion-safe:animate-rise-in"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className={`mt-0.5 flex-none ${tone.dot}`}
      >
        <circle cx="12" cy="12" r="9" />
        <path d={tone.icon} />
      </svg>
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{toast.title}</div>
        <div className="truncate text-xs text-neutral-700">{toast.description}</div>
      </div>
      <button
        type="button"
        onClick={toast.action.run}
        className="flex-none cursor-pointer rounded-md border border-divider px-2 py-1 text-xs hover:bg-neutral-100"
      >
        {toast.action.label}
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => close(toast.id)}
        className="flex-none cursor-pointer rounded px-1 text-neutral-600 hover:text-text"
      >
        ×
      </button>
    </li>
  );
}

/** The in-app notifications, newest at the bottom, over the page's top right corner. */
export function NotificationToasts() {
  const toasts = useNotificationToasts((state) => state.toasts);
  return (
    <section
      aria-label="Notification toasts"
      aria-live="polite"
      className="pointer-events-none fixed top-3 right-3 z-50"
    >
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {toasts.map((toast) => (
          <Toast key={toast.id} toast={toast} />
        ))}
      </ol>
    </section>
  );
}
