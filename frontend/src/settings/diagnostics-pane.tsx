import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { activityTabPath } from '../activity/activity-tabs';
import { Button, Spinner } from '../components/ui/button';
import { Segmented } from '../components/ui/segmented';
import { useRefreshDiagnostics, useSystemFootprint } from '../lib/diagnostics-queries';
import { useAddress } from '../lib/remember';
import { LogView } from './diagnostics/log';
import { Ago, type DiagnosticsView, SMALL } from './diagnostics/look';
import { MachineView } from './diagnostics/machine';
import { ProblemsView, useProblems } from './diagnostics/problems';
import { SetupView } from './diagnostics/setup';
import { TracesView } from './diagnostics/traces';
import { settingAnchor } from './setting-row';

const VIEWS: { value: DiagnosticsView; label: string; title: string }[] = [
  { value: 'problems', label: 'Problems', title: 'What went wrong, and what to do about it' },
  { value: 'log', label: 'Log', title: "The daemon's own log" },
  { value: 'traces', label: 'Traces', title: 'Requests, agent runs and Scans, with how long each took' },
  { value: 'machine', label: 'Machine', title: 'CPU, memory, disk and Child processes' },
  { value: 'setup', label: 'Setup', title: 'Logging, OTLP export and Feedback' },
];

/**
 * Settings › Diagnostics, a view at a time: Problems first, then the Log and Traces they lead to, the Machine and
 * Setup. The view, the moment the log is open at and the span search are in the address.
 */
export function DiagnosticsPane() {
  const [address, setAddress] = useAddress('view', 'at', 'q');
  const { hash } = useLocation();
  const problems = useProblems();
  // A setting found by Settings search is on Setup.
  const first = hash === `#${settingAnchor('otlp-export')}` ? 'setup' : 'problems';
  const view = VIEWS.find((one) => one.value === address.view)?.value ?? first;
  const show = (next: DiagnosticsView) => setAddress({ view: next, at: null, q: null });
  const showLog = (at: string) => setAddress({ view: 'log', at, q: null });
  const count = problems.open.length;
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented
          label="Diagnostics view"
          hideLabel
          options={VIEWS.map((one) =>
            one.value === 'problems' && count > 0
              ? { ...one, detail: <span className="ml-1.5 text-accent-700">{count}</span> }
              : one,
          )}
          value={view}
          onChange={show}
        />
        <RefreshBar />
      </div>
      {view === 'problems' && <ProblemsView problems={problems} onView={show} onLog={showLog} />}
      {view === 'log' && <LogView at={address.at} onAt={(at) => setAddress({ at })} />}
      {view === 'traces' && (
        <TracesView
          text={address.q ?? ''}
          onText={(text) => setAddress({ q: text === '' ? null : text }, { replace: true })}
          onLog={showLog}
        />
      )}
      {view === 'machine' && <MachineView />}
      {view === 'setup' && <SetupView />}
      <p className="m-0 mt-6 px-1 text-xs text-neutral-700">
        Agent runs that failed, with every step, are on{' '}
        <Link className="text-accent-700 underline" to={activityTabPath('failures')}>
          Failed runs
        </Link>
        , and what the agents did is on{' '}
        <Link className="text-accent-700 underline" to={activityTabPath('insights')}>
          Insights
        </Link>
        .
      </p>
    </div>
  );
}

/** When the tab last read the machine, and a Refresh that reads every figure again now. */
function RefreshBar() {
  const system = useSystemFootprint();
  const refresh = useRefreshDiagnostics();
  const [busy, setBusy] = useState(false);
  return (
    <div className="ml-auto flex items-center gap-3 px-1 text-xs text-neutral-700">
      {system.dataUpdatedAt > 0 && (
        <span>
          Checked <Ago at={system.dataUpdatedAt} />
        </span>
      )}
      <Button
        className={SMALL}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void refresh().finally(() => setBusy(false));
        }}
      >
        {busy ? <Spinner /> : 'Refresh'}
      </Button>
    </div>
  );
}
