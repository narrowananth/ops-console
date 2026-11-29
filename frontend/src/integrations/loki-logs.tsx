import { ConnectorId, HealthStatus, LOKI_ROUTES, type LogSetup } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import { usePickables } from '../lib/queries';
import { ascending } from '../lib/sort';
import { LogSetupSwitch } from './log-setup';
import { asksPick, PickStep } from './pick-step';
import { ChoiceCard, type ConnectPane, SignInStep } from './sign-in-step';

const NOTES = {
  local: 'Local reads a Loki or Grafana on this Mac, usually one in Docker.',
  prod: 'Prod reads production: Grafana Cloud, a Grafana you host, or a Loki you host.',
};

type LokiRoute = (typeof LOKI_ROUTES)[number];

const ROUTE_LABEL: Record<LokiRoute, string> = {
  grafana_cloud: 'Grafana Cloud',
  grafana_url: 'Self-hosted Grafana',
  direct: 'Direct Loki',
};

const ROUTE_HINT =
  "Grafana Cloud reads through its hosted MCP server. Self-hosted Grafana reads through your Grafana's data source proxy with a service account token. Direct Loki reads the Loki's own HTTP API at a URL.";

const LOCAL_URL = 'http://localhost:3100';

const FIELD = 'w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** The Local / Prod tabs, then the route and fields of the tab picked. Each setup starts from its own saved values. */
export function LokiStep(pane: ConnectPane) {
  return (
    <LogSetupSwitch connector={pane.connector} notes={NOTES}>
      {(view, setup) => <LokiSetup {...pane} connector={view} setup={setup} />}
    </LogSetupSwitch>
  );
}

type SetupPane = ConnectPane & { setup: LogSetup };

/** The route, then that route's fields. The route's own fields show only on the route the setup is saved with. */
function LokiSetup({ connector, setup, pending, cancelling, onConnect, onCancel }: SetupPane) {
  const saved = LOKI_ROUTES.find((route) => route === connector.config.route) ?? 'grafana_cloud';
  const [route, setRoute] = useState<LokiRoute>(saved);
  const waiting = connector.sign_in !== null;
  // Another route than the saved one has nothing checked yet.
  const here =
    route === saved
      ? connector
      : {
          ...connector,
          status: HealthStatus.Off,
          status_detail: null,
          config: { ...connector.config, url: '', org_id: '', datasource_uid: '' },
        };
  const pane = { connector: here, setup, pending, cancelling, onCancel };
  return (
    <>
      <ChoiceCard label="Route">
        <Segmented
          label="Route"
          hint={ROUTE_HINT}
          value={route}
          onChange={setRoute}
          options={LOKI_ROUTES.map((value) => ({ value, label: ROUTE_LABEL[value], disabled: waiting }))}
        />
      </ChoiceCard>
      {route === 'direct' ? (
        <DirectLoki {...pane} onConnect={onConnect} />
      ) : route === 'grafana_url' ? (
        <SelfHostedGrafana {...pane} onConnect={onConnect} savedRoute={saved} />
      ) : (
        <GrafanaCloud {...pane} onConnect={(body) => onConnect({ route, setup, ...body })} />
      )}
    </>
  );
}

/** Grafana Cloud's sign-in; a stack with several Loki data sources asks for one after. */
function GrafanaCloud({ connector, setup, pending, cancelling, onConnect, onCancel }: SetupPane) {
  const choosing = asksPick(connector, ConnectorId.LokiLogs);
  const connected = connector.status === HealthStatus.Ok;
  return (
    <>
      <SignInStep
        // The question has its own picker below: the step does not show it as a failure.
        connector={choosing ? { ...connector, status_detail: null } : connector}
        pending={pending}
        cancelling={cancelling}
        onConnect={() => onConnect({})}
        onCancel={onCancel}
        detail={
          connected && connector.account_label
            ? `Reading the Loki data source ${connector.account_label}.`
            : "Opens Grafana Cloud's sign-in page in your browser."
        }
      />
      {choosing && (
        <PickStep
          id={ConnectorId.LokiLogs}
          setup={setup}
          pending={pending}
          onPick={(datasource_uid) => onConnect({ datasource_uid })}
        />
      )}
    </>
  );
}

/** A secret field: it goes to the Keychain and the field empties once sent. */
function SecretField({
  label,
  note,
  value,
  onChange,
}: {
  label: string;
  note: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-semibold">{label}</span>
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={FIELD}
      />
      <span className="text-neutral-700">{note}</span>
    </label>
  );
}

/** A Loki's own HTTP API: the daemon reads it with no MCP server. */
function DirectLoki({ connector, setup, pending, onConnect }: SetupPane) {
  const [url, setUrl] = useState(text(connector.config.url) || (setup === 'local' ? LOCAL_URL : ''));
  const [tenant, setTenant] = useState(text(connector.config.org_id));
  const [token, setToken] = useState('');
  const connected = connector.status === HealthStatus.Ok;
  return (
    <ChoiceCard label="Loki">
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">Loki URL</span>
        <input
          value={url}
          placeholder={LOCAL_URL}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setUrl(event.target.value)}
          className={FIELD}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">Tenant (optional)</span>
        <input
          value={tenant}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setTenant(event.target.value)}
          className={FIELD}
        />
        <span className="text-neutral-700">Sent as X-Scope-OrgID, for a Loki that has tenants.</span>
      </label>
      <SecretField
        label="Token (optional)"
        note={`Sent as a Bearer token. The console keeps it in the macOS Keychain and never shows it again.${connected ? ' Leave it blank to keep the one it holds.' : ''}`}
        value={token}
        onChange={setToken}
      />
      <Refusal connector={connector} />
      <Button
        className="self-start"
        variant={connected ? 'secondary' : 'primary'}
        disabled={pending || connector.status === HealthStatus.Checking || url.trim() === ''}
        onClick={() => {
          const key = token.trim();
          onConnect({
            route: 'direct',
            setup,
            url: url.trim(),
            org_id: tenant.trim(),
            ...(key === '' ? {} : { token: key }),
          });
          // The token is gone from the page once sent; a refused one is typed again.
          setToken('');
        }}
      >
        {connected ? 'Reconnect' : 'Connect'}
      </Button>
    </ChoiceCard>
  );
}

/** A self-hosted Grafana: its address, a service account token, and the Loki data source to read through it. */
function SelfHostedGrafana({
  connector,
  setup,
  savedRoute,
  pending,
  onConnect,
}: SetupPane & { savedRoute: LokiRoute }) {
  const keptUid = savedRoute === 'grafana_url' ? text(connector.config.datasource_uid) : '';
  const [url, setUrl] = useState(savedRoute === 'grafana_url' ? text(connector.config.url) : '');
  const [token, setToken] = useState('');
  const [uid, setUid] = useState(keptUid);
  const connected = connector.status === HealthStatus.Ok;
  // The daemon holds a token once this Grafana has been connected; until then the list cannot be asked for.
  const held =
    savedRoute === 'grafana_url' && text(connector.config.url) !== '' && connector.status !== HealthStatus.Off;
  const send = (key: string) =>
    onConnect({
      route: 'grafana_url',
      setup,
      url: url.trim(),
      ...(key === '' ? {} : { token: key }),
      ...(uid === '' ? {} : { datasource_uid: uid }),
    });
  return (
    <ChoiceCard label="Grafana">
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">Grafana URL</span>
        <input
          value={url}
          placeholder="https://grafana.example.com"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setUrl(event.target.value)}
          className={FIELD}
        />
      </label>
      <SecretField
        label="Service account token"
        note={`A service account with the Viewer role. The console keeps the token in the macOS Keychain and never shows it again.${held ? ' Leave it blank to keep the one it holds.' : ''}`}
        value={token}
        onChange={setToken}
      />
      {held && <LokiDataSources setup={setup} value={uid} disabled={pending} onChange={setUid} />}
      <Refusal connector={connector} />
      <Button
        className="self-start"
        variant={connected ? 'secondary' : 'primary'}
        disabled={
          pending || connector.status === HealthStatus.Checking || url.trim() === '' || (token.trim() === '' && !held)
        }
        onClick={() => {
          send(token.trim());
          // The token is gone from the page once sent; a refused one is typed again.
          setToken('');
        }}
      >
        {connected ? 'Reconnect' : 'Connect'}
      </Button>
    </ChoiceCard>
  );
}

/** The Loki data sources the setup's Grafana lists, A to Z. The choice is sent with Connect. */
function LokiDataSources({
  setup,
  value,
  disabled,
  onChange,
}: {
  setup: LogSetup;
  value: string;
  disabled: boolean;
  onChange: (uid: string) => void;
}) {
  const found = usePickables(ConnectorId.LokiLogs, setup);
  const options = [
    { value: '', label: 'Choose a data source…' },
    ...ascending(found.data ?? [], (pick) => pick.name).map((pick) => ({ value: pick.id, label: pick.name })),
  ];
  return (
    <div className="flex flex-col gap-1 text-xs">
      <span className="font-semibold">Loki data source</span>
      {found.isPending && (
        <p role="status" className="m-0 text-neutral-700">
          Reading the list…
        </p>
      )}
      {found.isError && (
        <p role="alert" className="m-0 text-accent-700">
          {found.error.message}
        </p>
      )}
      {found.isSuccess && found.data.length === 0 && <p className="m-0 text-neutral-700">Nothing to choose from.</p>}
      {found.isSuccess && found.data.length > 0 && (
        <Dropdown label="Loki data source" value={value} options={options} disabled={disabled} onChange={onChange} />
      )}
    </div>
  );
}

/** Why the last check of this setup failed, under its fields. */
function Refusal({ connector }: { connector: ConnectPane['connector'] }) {
  const refused = connector.status === HealthStatus.Fail || connector.status === HealthStatus.Auth;
  if (!refused || !connector.status_detail) return null;
  return (
    <div role="alert" className="text-xs text-accent-700">
      {connector.status_detail}
    </div>
  );
}
