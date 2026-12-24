import { ProcessKind } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { duration, useNow } from '../../components/ui/elapsed';
import { formatBytes } from '../../lib/bytes';

export const SMALL = 'px-3 py-1.25 text-xs';
export const INPUT =
  'min-w-0 flex-1 rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400 read-only:text-neutral-700';
export const TABLE = 'w-full border-collapse text-left text-xs [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-2';
export const HEAD = 'border-b border-line text-[11px] font-semibold text-neutral-700';

export const when = (iso: string) => new Date(iso).toLocaleTimeString();
export const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`);
export const signedBytes = (value: number) => (value < 0 ? `−${formatBytes(-value)}` : formatBytes(value));
export const percent = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)}%`;

export const KIND_LABEL: Record<ProcessKind, string> = {
  [ProcessKind.Daemon]: 'Daemon',
  [ProcessKind.Agent]: 'Agent',
  [ProcessKind.McpServer]: 'MCP server',
  [ProcessKind.Terminal]: 'Terminal',
  [ProcessKind.Other]: 'Other',
};

/** `4s ago`, `3m 05s ago`: how long since `at`, counting while shown. */
export function Ago({ at }: { at: number }) {
  const now = useNow(true);
  return <>{now - at < 1000 ? 'just now' : `${duration(now - at)} ago`}</>;
}

export function Figure({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="min-w-0">
      <div className="font-heading text-lg font-semibold">{value}</div>
      <div className="text-[11px] text-neutral-700">{label}</div>
    </div>
  );
}

export const SEARCH =
  'min-w-48 flex-1 rounded-md border border-divider bg-card px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent-400';

/** The parts of the Diagnostics tab, in the address as `view`; Problems is the tab itself. */
export type DiagnosticsView = 'problems' | 'log' | 'traces' | 'machine' | 'setup';
