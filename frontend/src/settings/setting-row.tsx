import { type ReactNode, useEffect, useRef, useState } from 'react';
import { FoldTitle } from '../components/ui/fold';
import { SettingTools } from './settings-scope';

/** The anchor a Settings search hit and a `#setting-<id>` link scroll to. */
export const settingAnchor = (id: string) => `setting-${id}`;

/** Fired at an element a search hit names, so a folded section around it opens first. */
export const REVEAL_EVENT = 'settings-reveal';

/**
 * One row of a Settings section: its title, what it does, and its control. A row named by `setting` (an id in
 * `registry.ts`) is a search target, and shows Reset when changed and its Repo scope beside the title.
 */
export type SettingRowProps = {
  title: ReactNode;
  text: ReactNode;
  setting?: string;
  /** A line under the text, in code type. */
  note?: ReactNode;
  wrap?: boolean;
  children?: ReactNode;
};

export function SettingRow({ title, text, setting, note, wrap = false, children }: SettingRowProps) {
  return (
    <div
      id={setting === undefined ? undefined : settingAnchor(setting)}
      className={`flex items-center gap-4 px-5 py-4 scroll-mt-6 ${wrap ? 'flex-wrap' : ''}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
          {title}
          {setting !== undefined && <SettingTools setting={setting} />}
        </div>
        <div className="text-xs text-neutral-700">{text}</div>
        {note && <div className="mt-0.5 font-mono text-[11px] text-neutral-600">{note}</div>}
      </div>
      {children}
    </div>
  );
}

/**
 * A folded part of a section, such as Advanced. Its rows stay in the page while it is folded, so a search hit on one
 * opens it and scrolls to the row.
 */
export function SettingsFold({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = body.current;
    if (!node) return;
    const reveal = () => setOpen(true);
    node.addEventListener(REVEAL_EVENT, reveal);
    return () => node.removeEventListener(REVEAL_EVENT, reveal);
  }, []);
  return (
    <>
      <div className="px-5 py-3">
        <FoldTitle label={label} folded={!open} onToggle={() => setOpen((now) => !now)}>
          <span className="text-xs font-semibold">Advanced</span>
        </FoldTitle>
      </div>
      <div ref={body} hidden={!open} data-settings-fold>
        {children}
      </div>
    </>
  );
}

/**
 * Scrolls to the row or section `id` names, opening every fold around it first, and marks the row for a moment so the
 * eye finds it. False when the page does not hold it yet.
 */
export function revealSetting(id: string, section?: string): boolean {
  // A setting with no row of its own, such as a list, is its section.
  const target =
    document.getElementById(id) ??
    (section === undefined
      ? null
      : document.querySelector<HTMLElement>(`section[aria-label="${CSS.escape(section)}"]`));
  if (!target) return false;
  for (let fold = target.closest<HTMLElement>('[data-settings-fold]'); fold; ) {
    fold.dispatchEvent(new Event(REVEAL_EVENT));
    fold = fold.parentElement?.closest<HTMLElement>('[data-settings-fold]') ?? null;
  }
  // Two frames: an opened fold draws in the first.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: 'center' });
      if (!id.startsWith('setting-')) return;
      target.dataset.found = 'true';
      setTimeout(() => delete target.dataset.found, 1600);
    }),
  );
  return true;
}
