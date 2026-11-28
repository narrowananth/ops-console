import type { ReactNode } from 'react';

/** The head of a group on the Integrations page: its title, a line on what it holds, and its buttons. */
export function GroupHeader({ title, sub, children }: { title: string; sub: string; children?: ReactNode }) {
  return (
    <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-0.5">
      <h2 className="m-0 text-[15px]">{title}</h2>
      <span className="text-xs text-neutral-700">{sub}</span>
      {children && <span className="ml-auto flex items-center gap-2">{children}</span>}
    </div>
  );
}
