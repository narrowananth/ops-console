import { type Connector, ConnectorId, HealthStatus, LOG_SETUPS, type LogSetup } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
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
 * A Local / Prod pill group and a switch. The pills pick which setup's fields show and carry its status; the active one is
 * tagged. The switch is what makes the setup shown the one the Monitor reads, so turning it on never deletes the other.
 */
export function LogSetupSwitch({
  connector,
  notes,
  children,
}: {
  connector: Connector;
  notes: Record<LogSetup, string>;
  /** The fields of one setup, given the Connector as that setup's pill sees it. */
  children: (view: Connector, setup: LogSetup) => ReactNode;
}) {
  const active = activeSetup(connector.config);
  const [tab, setTab] = useState<LogSetup>(active);
  const change = useSwitchLogSetup();
  const id = connector.id === ConnectorId.LokiLogs ? ConnectorId.LokiLogs : ConnectorId.OtelLogs;
  const view = setupView(connector, tab);
  const reading = tab === active;
  return (
    <div className="flex flex-col gap-3">
      <Segmented<LogSetup>
        label="Setup"
        value={tab}
        onChange={setTab}
        options={LOG_SETUPS.map((setup) => {
          const look = STATUS[setupView(connector, setup).status];
          return {
            value: setup,
            label: LABEL[setup],
            detail: (
              <span className="ml-2 inline-flex items-center gap-1.5 font-normal text-neutral-700">
                <span aria-hidden className={`size-1.5 rounded-full ${look.dot}`} />
                {look.word}
                {active === setup && (
                  <span className="rounded-full bg-accent-100 px-1.5 py-px text-[10px] font-semibold text-accent-700">
                    Active
                  </span>
                )}
              </span>
            ),
          };
        })}
      />
      <p className="m-0 text-xs text-neutral-700">
        {notes[tab]} {ENV_NOTE}
      </p>
      <div className="flex items-start gap-3 rounded-lg border border-line bg-card px-3 py-2.5">
        <Toggle
          checked={reading}
          label="The Monitor reads this setup"
          disabled={reading || change.isPending || connector.sign_in !== null}
          title={
            reading
              ? 'One setup is always read: turn the other one on to switch.'
              : `Make ${LABEL[tab]} the setup the Monitor reads. Nothing is deleted.`
          }
          onChange={() => change.mutate({ id, setup: tab })}
        />
        <div className="flex min-w-0 flex-col gap-0.5 text-xs">
          <span className="font-semibold">The Monitor reads this setup</span>
          <span className="text-neutral-700">
            {reading
              ? `${LABEL[tab]} is on: Scans, the schedule, Verify and Fix read it.`
              : `The Monitor reads ${LABEL[active]} now. Turn this on to read ${LABEL[tab]} instead; nothing is deleted.`}
          </span>
        </div>
      </div>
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
  );
}
