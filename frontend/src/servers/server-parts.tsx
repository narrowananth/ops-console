import { HealthStatus, type Server } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { buttonClasses } from '../components/ui/button';
import { useNow } from '../components/ui/elapsed';
import { iconLinkClasses } from '../components/ui/icon-button';
import { AgentIcon } from '../components/ui/icons';
import { ago } from '../health/health-parts';

/** From this percent used, a meter turns to the accent colour. */
const HOT = 90;
const SLOW_TICK_MS = 10_000;

export const isOnline = (server: Server): boolean => server.status === HealthStatus.Ok;

/** It answers, and is not about to go down for a restart. */
export const isReady = (server: Server): boolean => isOnline(server) && server.restarting_since === null;

/** `deploy@203.0.113.7:2222`, with the parts the operator gave. */
export const addressOf = ({ user, address, port }: Server): string =>
  `${user === null ? '' : `${user}@`}${address}${port === null ? '' : `:${port}`}`;

const STATUS: Record<HealthStatus, { word: string; dot: string; text: string }> = {
  [HealthStatus.Ok]: { word: 'Online', dot: 'bg-ok', text: 'text-ok' },
  [HealthStatus.Auth]: { word: 'Needs you', dot: 'bg-warn', text: 'text-warn' },
  [HealthStatus.Fail]: { word: 'Offline', dot: 'bg-accent', text: 'text-accent-700' },
  [HealthStatus.Off]: { word: 'Not checked', dot: 'bg-neutral-400', text: 'text-neutral-700' },
  [HealthStatus.Checking]: { word: 'Checking', dot: 'bg-warn animate-pulse', text: 'text-neutral-700' },
};

const RESTARTING = { word: 'Restarting', dot: 'bg-warn animate-pulse', text: 'text-warn' };

export function ServerStatus({ server }: { server: Server }) {
  const { word, dot, text } = server.restarting_since === null ? STATUS[server.status] : RESTARTING;
  return (
    <span className={`inline-flex flex-none items-center gap-1.5 text-xs font-semibold ${text}`}>
      <span aria-hidden className={`size-2 flex-none rounded-full ${dot}`} />
      {word}
    </span>
  );
}

/** One measure of the machine: its name, a bar when it has a share, and its value. A value the machine does not say is a dash. */
export function Meter({ label, percent, children }: { label: string; percent: number | null; children?: ReactNode }) {
  const hot = percent !== null && percent >= HOT;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-xs">
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-neutral-700" title={label}>
          {label}
        </span>
        <span
          className={`flex-none font-mono tabular-nums ${hot ? 'font-semibold text-accent-700' : 'text-neutral-800'}`}
        >
          {children ?? (percent === null ? '–' : `${Math.round(percent)}%`)}
        </span>
      </div>
      <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-neutral-200">
        <span
          className={`block h-1.5 rounded-full ${hot ? 'bg-accent' : 'bg-text'}`}
          style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }}
        />
      </span>
    </div>
  );
}

export const CARD = 'rounded-xl border border-line bg-card shadow-sm';
export const TH = 'px-4 py-2 text-left text-[10px] font-bold tracking-wide text-neutral-700 uppercase';
export const TD = 'px-4 py-2.5 align-middle';

/** A page of blocks, as wide as the console's other pages and in the middle of the window. */
export const Column = ({ children }: { children: ReactNode }) => (
  <div className="mx-auto w-full max-w-[1400px] self-start px-8 py-6 max-[900px]:px-4 max-[900px]:py-4">{children}</div>
);

/** A titled part of a page. */
export function Block({
  title,
  icon,
  sub,
  aside,
  level = false,
  children,
}: {
  title: string;
  icon?: ReactNode;
  sub?: ReactNode;
  aside?: ReactNode;
  /** It stands beside others in a grid, which sets the space between them. */
  level?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className={level ? 'min-w-0' : 'mt-7 first:mt-0'}>
      <div className="mb-2 flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 px-1">
        {icon}
        <h2 className="m-0 text-[15px]">{title}</h2>
        {sub && <span className="text-xs text-neutral-700">{sub}</span>}
        <span className="flex-1" />
        {aside}
      </div>
      {children}
    </section>
  );
}

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'idle';

const PILL: Record<Tone, string> = {
  ok: 'bg-ok/12 text-ok',
  warn: 'bg-warn/15 text-warn',
  bad: 'bg-accent-100 text-accent-800',
  info: 'bg-info/12 text-info',
  idle: 'bg-neutral-200 text-neutral-700',
};

export const DOT: Record<Tone, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  bad: 'bg-accent',
  info: 'bg-info',
  idle: 'bg-neutral-400',
};

export const Pill = ({ tone, title, children }: { tone: Tone; title?: string; children: ReactNode }) => (
  <span
    title={title}
    className={`flex-none rounded-full px-2 py-px text-[10px] font-semibold whitespace-nowrap ${PILL[tone]}`}
  >
    {children}
  </span>
);

/** `42s ago`, ticking on its own. */
export function Ago({ at }: { at: string }) {
  const now = useNow(true, SLOW_TICK_MS);
  return <>{ago(now - Date.parse(at))}</>;
}

/** The New Session form with the question filled in; nothing is sent until the operator presses Start. */
export const askPath = (prompt: string): string => `/sessions?${new URLSearchParams({ new: '1', prompt })}`;

const ASK_TITLE = 'Opens a new Session with the question filled in';

export const AskAgent = ({ prompt, children = 'Ask the agent' }: { prompt: string; children?: ReactNode }) => (
  <Link
    to={askPath(prompt)}
    title={ASK_TITLE}
    className={`${buttonClasses({ className: 'px-2.5 py-1 text-xs' })} no-underline`}
  >
    <AgentIcon />
    {children}
  </Link>
);

/** The same as an icon, for a row. */
export const AskIcon = ({ prompt, about }: { prompt: string; about: string }) => (
  <Link
    to={askPath(prompt)}
    aria-label={`Ask the agent about ${about}`}
    title={`Ask the agent about ${about}. ${ASK_TITLE}`}
    className={iconLinkClasses}
  >
    <AgentIcon />
  </Link>
);

export const FIELD = 'w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text';

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs">
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the control is the child */}
      <label className="flex flex-col gap-1">
        <span className="font-semibold text-text">{label}</span>
        {children}
      </label>
      {hint && <span className="text-neutral-700">{hint}</span>}
    </div>
  );
}

export function Failure({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="m-0 text-xs break-words text-accent-700">
      {children}
    </p>
  );
}

/** One headline number; a bar under it when it is a share. */
export function Tile({
  label,
  percent = null,
  value,
  hot = percent !== null && percent >= HOT,
  sub,
}: {
  label: string;
  percent?: number | null;
  value?: string;
  /** Past where it is fine. */
  hot?: boolean;
  sub: (string | false | null)[];
}) {
  const says = sub.filter(Boolean).join(' · ');
  return (
    <div className={`min-w-0 px-4 py-3 ${CARD}`}>
      <div className="truncate text-xs text-neutral-700" title={label}>
        {label}
      </div>
      <div className={`mt-0.5 truncate font-mono text-xl font-bold tabular-nums ${hot ? 'text-accent-700' : ''}`}>
        {value ?? (percent === null ? '–' : `${Math.round(percent)}%`)}
      </div>
      <div className="mt-0.5 truncate text-xs text-neutral-700" title={says}>
        {says}
      </div>
      {value === undefined && (
        <span aria-hidden className="mt-2.5 block h-1.5 overflow-hidden rounded-full bg-neutral-200">
          <span
            className={`block h-1.5 rounded-full ${hot ? 'bg-accent' : 'bg-text'}`}
            style={{ width: `${Math.min(100, percent ?? 0)}%` }}
          />
        </span>
      )}
    </div>
  );
}

/** A fact of a card: its name, and what it is. */
export const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
    <dt className="flex-none text-xs text-neutral-700">{label}</dt>
    <dd className="m-0 min-w-0 text-right break-words">{children}</dd>
  </div>
);
