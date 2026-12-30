import { ErrorCode, LOG_SOURCES } from '@ops-console/shared';
import { useCallback, useMemo, useState } from 'react';
import { BrandIcon, CONNECTOR_BRAND } from '../components/ui/brand-icon';
import { Empty } from '../components/ui/empty';
import { ApiError } from '../lib/api';
import { useAlert, useConnectors, useServices } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { AlertDrawer } from './alert-drawer';
import { AlertsTable } from './alerts-table';
import { CONNECT_A_SOURCE, connectedSources, downSources, useSourceFilter } from './log-source';
import { useMonitorData } from './monitor-data';
import { MonitorHeader } from './monitor-header';
import { useScanScope } from './scan-scope';
import { SourceTabs } from './source-tabs';

export function MonitorView() {
  // The picked Alert lives in the address: Back steps through it and a reload keeps it.
  const [{ alert }, setAddress] = useAddress('alert');
  // An Alert that is gone leaves nothing picked. The picked one is read alone: it may be a closed one, which the list
  // holds only once asked for. The Alert's own view reads the same query.
  const picked = useAlert(alert ?? '', alert !== null);
  const alertId =
    alert !== null && picked.error instanceof ApiError && picked.error.code === ErrorCode.NotFound ? null : alert;
  const connectors = useConnectors();
  const services = useServices();
  const sources = connectedSources(connectors.data?.data ?? []);
  const down = downSources(connectors.data?.data ?? []);
  const [source, setSource] = useSourceFilter();
  const scope = useScanScope();
  const data = useMonitorData(sources, source, scope.range);
  // The error counts of each Route's last Scans, for the list's trend column.
  const trends = useMemo(() => {
    const byRoute = new Map<string, number[]>();
    for (const one of services.data ?? []) for (const route of one.routes) byRoute.set(route.id, route.trend);
    return byRoute;
  }, [services.data]);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const close = useCallback(() => setAddress({ alert: null }), [setAddress]);

  if (connectors.isPending || services.isPending) return <Empty>Reading the Monitor…</Empty>;
  if (sources.length === 0 && (services.data?.length ?? 0) === 0) {
    return (
      <Empty>
        <span className="flex items-center gap-2.5">
          {LOG_SOURCES.map((one) => (
            <BrandIcon key={one} brand={CONNECTOR_BRAND[one]} size="sm" />
          ))}
          {CONNECT_A_SOURCE}.
        </span>
      </Empty>
    );
  }
  return (
    <div ref={setBox} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <MonitorHeader data={data} source={source} scope={scope} down={down} />
      <SourceTabs sources={sources} down={down} source={source} onSource={setSource} codes={scope.codes} />
      <AlertsTable
        codes={scope.codes}
        range={scope.range}
        selected={alertId}
        open={alertId === null ? undefined : picked.data}
        onSelect={(id) => setAddress({ alert: id })}
        source={source}
        trends={trends}
      />
      <AlertDrawer id={alertId} container={box} onClose={close} />
    </div>
  );
}
