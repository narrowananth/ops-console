import type { ReactNode } from 'react';
import { ManagedSetting } from '../settings/managed-setting';
import { windowOs } from './window-frame';

/**
 * A sidebar page. The sidebar already names the page, so a page with no actions has no bar: its title stays as a
 * hidden h1 and the body takes the whole height. A page with actions gets one slim bar, the title small on the left
 * (the line under it is the tooltip) and the actions on the right; the title starts at the same place on every page.
 * In the Desktop app on Windows and Linux every page has the bar, for the window buttons at its right, unless its own
 * top row leaves room for them (`ownTop`).
 */
export function Page({
  title,
  sub,
  actions,
  ownTop = false,
  children,
}: {
  title: string;
  sub: string;
  actions?: ReactNode;
  ownTop?: boolean;
  children: ReactNode;
}) {
  const os = windowOs();
  const underButtons = !ownTop && os !== null && os !== 'darwin';
  return (
    <div data-slot="page" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {actions || underButtons ? (
        <header className="window-drag window-end flex h-10 min-h-(--window-row,0px) flex-none items-center gap-2 border-b border-line px-6">
          <h1 title={sub} className="m-0 flex-none text-[13px] whitespace-nowrap">
            {title}
          </h1>
          <span className="flex-1" />
          <div className="flex items-center gap-2 [&>button]:py-1 [&>button]:text-[13px]">{actions}</div>
        </header>
      ) : (
        <h1 className="sr-only">{title}</h1>
      )}
      <div className="flex min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}

/** One group of settings on a column page: a heading and a line under it, then its rows in a card. */
export function Section({
  title,
  sub,
  aside,
  level = 2,
  icon,
  setting,
  children,
}: {
  title: string;
  /** The Settings key or dot path the rows set: locked, they show Managed by and take no changes. */
  setting?: string;
  /** A small mark before the title, such as an agent's. */
  icon?: ReactNode;
  sub?: ReactNode;
  aside?: ReactNode;
  /** The heading's level, deeper for a Section inside a group with its own heading. */
  level?: 2 | 3 | 4;
  children: ReactNode;
}) {
  const Heading = (['h2', 'h3', 'h4'] as const)[level - 2] ?? 'h2';
  return (
    <section aria-label={title} className="mb-8 last:mb-0">
      <div className="mb-3 flex items-end gap-4 px-1">
        <div className="min-w-0 flex-1">
          <Heading className={`m-0 text-[15px] ${icon ? 'flex items-center gap-2' : ''}`}>
            {icon && (
              <span aria-hidden className="inline-flex">
                {icon}
              </span>
            )}
            {title}
          </Heading>
          {sub && <p className="mt-1 mb-0 text-xs text-neutral-700">{sub}</p>}
        </div>
        {aside}
      </div>
      <div className="overflow-hidden rounded-xl border border-line bg-card shadow-sm">
        {setting ? (
          <ManagedSetting path={setting} block>
            {children}
          </ManagedSetting>
        ) : (
          children
        )}
      </div>
    </section>
  );
}
