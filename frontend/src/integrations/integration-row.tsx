import { type HealthItem, isFailing } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { BrandIcon } from '../components/ui/brand-icon';
import type { BrandSlug } from '../components/ui/brands';
import { FailingPill, HealthLine, isRecovered, RecoveredPill, rowDomId } from '../health/health-parts';
import type { StatusLook } from '../mcp/status';

const action =
  'min-w-21 cursor-pointer border px-3 py-1.25 text-center text-xs font-semibold shadow-sm transition-colors disabled:cursor-default disabled:opacity-50';

/** The row action: a small button, the same for Connectors and MCP Servers. */
export const rowAction = `${action} border-line bg-card text-text hover:bg-neutral-200`;

/** The row action when the row needs the operator: Sign in or Reconnect. */
export const rowActionAttention = `${action} border-accent/45 bg-accent-100 text-accent-700 hover:bg-accent-200`;

/** One card of Integrations: icon, name, a line under it, the status, and one action. */
export function IntegrationRow(props: {
  label: string;
  brand: BrandSlug;
  name: ReactNode;
  line: string;
  alert?: boolean;
  /** What the automatic checks know of it: the pill, the reason, the history. */
  health?: HealthItem;
  selected?: boolean;
  status: StatusLook;
  onOpen: () => void;
  action: ReactNode;
}) {
  const failing = props.health !== undefined && isFailing(props.health.status);
  const line = failing ? (props.health?.detail ?? props.line) : props.line;
  const alert = props.alert || failing;
  return (
    <li
      aria-label={props.label}
      id={props.health ? rowDomId(props.health) : undefined}
      tabIndex={-1}
      className={`flex min-w-0 flex-col rounded-lg border outline-none transition-colors ${
        props.selected
          ? 'border-accent-200 bg-accent-100'
          : failing
            ? 'border-accent-200 bg-accent-100/50'
            : 'border-line bg-card hover:bg-neutral-200/70'
      }`}
    >
      <div className="flex items-center gap-2 pr-3">
        <button
          type="button"
          onClick={props.onOpen}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent py-2 pl-3 text-left text-text"
        >
          <BrandIcon brand={props.brand} size="lg" />
          <span className="min-w-0">
            <span className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold">{props.name}</span>
              {props.health && !failing && isRecovered(props.health) && <RecoveredPill />}
            </span>
            <span className={`block truncate text-xs ${alert ? 'text-accent-700' : 'text-neutral-700'}`}>{line}</span>
            {failing ? (
              <FailingPill since={props.health?.failing_since ?? null} />
            ) : (
              <span title={props.status.tip} className={`block truncate font-mono text-xs ${props.status.className}`}>
                {props.status.glyph}
              </span>
            )}
          </span>
        </button>
        {props.action}
      </div>
      {props.health && (
        <div className="pr-3 pb-2 pl-17">
          <HealthLine item={props.health} />
        </div>
      )}
    </li>
  );
}
