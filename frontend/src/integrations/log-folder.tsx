import { type Connector, HealthStatus, type LogSetup } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { usePickLogFolder } from '../lib/queries';
import { activeSetup, LogSetupSwitch } from './log-setup';
import { ChoiceCard, type ConnectPane, SignInStep } from './sign-in-step';

/** The Log folder the Connector reads, kept across a Disconnect; empty until one is chosen. */
export function savedFolder(connector: Connector): string {
  return typeof connector.config.folder === 'string' ? connector.config.folder : '';
}

const NOTES = {
  local: 'Local reads a folder on this machine your Collector writes to.',
  prod: "Prod reads the folder your production Collector's files reach: a mounted share or a copy.",
};

/** The Local / Prod tabs, then the folder of the tab picked. Each setup starts from its own saved folder. */
export function LogFolderStep(pane: ConnectPane) {
  return (
    <LogSetupSwitch connector={pane.connector} notes={NOTES}>
      {(view, setup) => <FolderSetup {...pane} connector={view} setup={setup} />}
    </LogSetupSwitch>
  );
}

/**
 * The folder comes from the macOS folder dialog, and Connect saves it for the tab's setup and checks it: the daemon says
 * why it cannot. A setup that is not active is only saved and checked; the Monitor keeps reading the active one.
 */
function FolderSetup({
  connector,
  setup,
  pending,
  cancelling,
  onConnect,
  onCancel,
}: ConnectPane & { setup: LogSetup }) {
  const reading = setup === activeSetup(connector.config);
  const [folder, setFolder] = useState(savedFolder(connector));
  const pick = usePickLogFolder();
  const connected = connector.status === HealthStatus.Ok;
  return (
    <>
      <ChoiceCard label="Log folder">
        <div className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
            <span
              className="font-semibold"
              title="The folder on this machine that Monitor reads OpenTelemetry logs from."
            >
              Log folder
            </span>
            <span className={`truncate font-mono text-[13px] ${folder === '' ? 'text-neutral-700' : ''}`}>
              {folder === '' ? 'No folder chosen' : folder}
            </span>
          </div>
          <Button
            className="shrink-0"
            title="Pick the folder your Collector's file exporter writes OTLP JSON logs to"
            disabled={pick.isPending || connector.sign_in !== null}
            onClick={() =>
              pick.mutate(undefined, {
                onSuccess: (path) => {
                  if (path !== null) setFolder(path);
                },
              })
            }
          >
            Choose folder…
          </Button>
        </div>
        {pick.error && (
          <div role="alert" className="text-xs text-accent-700">
            {pick.error.message}
          </div>
        )}
      </ChoiceCard>
      <SignInStep
        connector={connector}
        pending={pending}
        cancelling={cancelling}
        label="Start reading"
        title={reading ? 'Read the Log folder' : 'Check the Log folder'}
        detail={
          connected
            ? 'The console reads the .json and .jsonl files in it, and never writes there.'
            : "Reads the OTLP JSON logs your Collector's file exporter writes to the folder. The console only reads it."
        }
        blocked={folder === '' ? 'Choose the Log folder first' : undefined}
        onConnect={() => onConnect({ folder, setup })}
        onCancel={onCancel}
      />
    </>
  );
}
