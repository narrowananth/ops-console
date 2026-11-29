import { type Connector, ConnectorId, HealthStatus, LOG_SETUPS, type LogSetup } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Button } from '../components/ui/button';
import { useSwitchLogSetup } from '../lib/queries';

const LABEL: Record<LogSetup, string> = { local: 'Local', prod: 'Prod' };

/** Under every setup's note: why a Local and a Prod log can look like two Services. */
const ENV_NOTE =
  'Services keep their env, so Local and Prod logs show as different Services when their env values differ.';

const STATUS: Record<HealthStatus, { word: string; dot: string }> = {
  [HealthStatus.Ok]: { word: 'connected', dot: 'bg-ok' },
  [HealthStatus.Fail]: { word: 'failing', dot: 'bg-accent' },
  [HealthStatus.Auth]: { word: 'needs sign-in', dot: 'bg-accent' },
  [HealthStatus.Off]: { word: 'not set up', dot: 'bg-neutral-400' },
  [HealthStatus.Checking]: { word: 'checking', dot: 'bg-neutral-400' },
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** The setup a Connector reads: a Connector saved before setups existed is Prod. */
export function activeSetup(config: Record<string, unknown>): LogSetup {
  return LOG_SETUPS.find((setup) => setup === config.active_setup) ?? 'prod';
}

const parkedStatus = (status: unknown): HealthStatus =>
  status === HealthStatus.Ok || status === HealthStatus.Auth || status === HealthStatus.Fail
    ? status
    : HealthStatus.Off;

/**
 * The Connector as one setup's tab sees it. The active setup is the Connector itself. The other one's fields, status and
 * reason come from `config.parked`; a sign-in that waits belongs to the Connector and shows on both.
 */
export function setupView(connector: Connector, setup: LogSetup): Connector {
  if (setup === activeSetup(connector.config)) return connector;
  const { status, status_detail, checked_at, ...fields } = record(connector.config.parked);
  return {
    ...connector,
    status: parkedStatus(status),
    status_detail: text(status_detail) || null,
    account_label: null,
    last_checked_at: text(checked_at) || null,
    config: { ...connector.config, ...fields },
  };
}

/** The Integrations card line of Loki logs and OpenTelemetry logs: the active setup, then what it reads. */
export function logSetupLine(connector: Connector): string | null {
  const setup = LABEL[activeSetup(connector.config)];
  const { config } = connector;
  if (connector.id === ConnectorId.OtelLogs) return `${setup} · ${text(config.folder) || connector.via}`;
  if (connector.id !== ConnectorId.LokiLogs) return null;
  if (config.route === 'direct') return `${setup} · ${text(config.url) || 'Loki'}`;
  if (config.route === 'grafana_url') return `${setup} · ${text(config.url) || 'Grafana'}`;
  return `${setup} · Grafana Cloud${connector.account_label ? ` · ${connector.account_label}` : ''}`;
}

/**
 * A Local / Prod tab strip. Each tab shows its setup's status and the active one is tagged. Picking a tab only picks the
 * fields under it; Use this setup is what makes it the one the Monitor reads.
 */
export function LogSetupTabs({
  connector,
  notes,
  children,
}: {
  connector: Connector;
  notes: Record<LogSetup, string>;
  /** The fields of one setup, given the Connector as that setup's tab sees it. */
  children: (view: Connector, setup: LogSetup) => ReactNode;
}) {
  const active = activeSetup(connector.config);
  const [tab, setTab] = useState<LogSetup>(active);
  const change = useSwitchLogSetup();
  const id = connector.id === ConnectorId.LokiLogs ? ConnectorId.LokiLogs : ConnectorId.OtelLogs;
  const view = setupView(connector, tab);
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Setup" className="flex gap-1 border-b border-line">
        {LOG_SETUPS.map((setup) => {
          const look = STATUS[setupView(connector, setup).status];
          const selected = tab === setup;
          return (
            <button
              key={setup}
              type="button"
              role="tab"
              id={`log-setup-${setup}`}
              aria-selected={selected}
              aria-controls="log-setup-panel"
              onClick={() => setTab(setup)}
              className={`-mb-px flex cursor-pointer flex-col items-start gap-0.5 border-0 border-b-2 bg-transparent px-3.5 py-1.5 text-left text-xs transition-colors ${selected ? 'border-accent font-semibold text-text' : 'border-transparent text-neutral-700 hover:text-text'}`}
            >
              <span className="flex items-center gap-1.5">
                {LABEL[setup]}
                {active === setup && (
                  <span className="rounded-full bg-accent-100 px-1.5 py-px text-[10px] font-semibold text-accent-700">
                    Active
                  </span>
                )}
              </span>
              <span className="flex items-center gap-1.5 font-normal text-neutral-700">
                <span aria-hidden className={`size-1.5 rounded-full ${look.dot}`} />
                {look.word}
              </span>
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id="log-setup-panel" aria-labelledby={`log-setup-${tab}`} className="flex flex-col gap-3">
        <p className="m-0 text-xs text-neutral-700">
          {notes[tab]} {ENV_NOTE}
        </p>
        {tab === active ? (
          <p className="m-0 text-xs font-semibold">Active: the Monitor reads this setup</p>
        ) : (
          <div className="flex items-center gap-3">
            <Button
              disabled={change.isPending || connector.sign_in !== null}
              title={`Make ${LABEL[tab]} the setup the Monitor reads. Nothing is deleted.`}
              onClick={() => change.mutate({ id, setup: tab })}
            >
              Use this setup
            </Button>
            <span className="text-xs text-neutral-700">The Monitor reads {LABEL[active]} now.</span>
          </div>
        )}
        {change.error && (
          <div role="alert" className="text-xs text-accent-700">
            {change.error.message}
          </div>
        )}
        {/* Each setup's fields start from its own saved values. */}
        <div key={tab} className="contents">
          {children(view, tab)}
        </div>
      </div>
    </div>
  );
}
