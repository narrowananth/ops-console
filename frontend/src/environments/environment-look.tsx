import { type LinkedEnvironment, LinkKind, LinkState, MachineKind } from '@ops-console/shared';
import type { ReactNode } from 'react';
import type { PathwayState } from '../components/ui/pathway';

/** What each link state reads as, and how its pill is tinted. */
export const LINK_STATE: Record<LinkState, { label: string; pill: PathwayState; dot: string }> = {
  [LinkState.Connecting]: { label: 'Connecting', pill: 'running', dot: 'bg-accent-400 animate-pulse' },
  [LinkState.Connected]: { label: 'Connected', pill: 'done', dot: 'bg-ok' },
  [LinkState.WaitingForApproval]: { label: 'Waiting for approval', pill: 'pending', dot: 'bg-accent-400' },
  [LinkState.NeedsPassword]: { label: 'Needs a password', pill: 'pending', dot: 'bg-accent-400' },
  [LinkState.Disconnected]: { label: 'Disconnected', pill: 'skipped', dot: 'bg-neutral-400' },
  [LinkState.Failed]: { label: 'Failed', pill: 'failed', dot: 'bg-accent-700' },
};

/** Where a Linked environment is: `ssh ops@devbox:2222`, `wsl Ubuntu`, or the other console's address. */
export function linkWhere(link: LinkedEnvironment): string {
  const target = link.target;
  if (target.kind === LinkKind.Ssh) {
    return `ssh ${target.user ? `${target.user}@` : ''}${target.host}${target.port ? `:${target.port}` : ''}`;
  }
  if (target.kind === LinkKind.Wsl) return `wsl ${target.distro}`;
  return target.url;
}

const glyph = (path: ReactNode) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    {path}
  </svg>
);

const MACHINE_ICONS: Record<MachineKind, ReactNode> = {
  [MachineKind.Laptop]: glyph(<path d="M4 6h16v10H4zM2 19h20" />),
  [MachineKind.Desktop]: glyph(<path d="M3 4h18v12H3zM8 20h8M12 16v4" />),
  [MachineKind.Server]: glyph(<path d="M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01" />),
  [MachineKind.VirtualMachine]: glyph(<path d="M4 4h16v16H4zM9 9h6v6H9z" />),
  [MachineKind.Cloud]: glyph(<path d="M7 18a5 5 0 1 1 .9-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 8z" />),
  [MachineKind.Wsl]: glyph(<path d="M4 5h16v14H4zM7 10l3 2-3 2M12 15h5" />),
  [MachineKind.Container]: glyph(<path d="M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8" />),
};

/** The icon beside an Environment label, by the kind of machine it runs on. */
export function MachineIcon({ kind }: { kind: MachineKind | null }) {
  return <span className="inline-flex flex-none text-neutral-700">{MACHINE_ICONS[kind ?? MachineKind.Server]}</span>;
}

export const SMALL = 'px-3 py-1.25 text-xs';
export const INPUT =
  'rounded-md border border-divider bg-card px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent-400';
