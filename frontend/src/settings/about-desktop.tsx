import { DesktopAppAction, type DesktopUpdateState, RELEASE_REPO } from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { desktopBridge } from '../lib/desktop';
import { useDesktopApp, useRequestDesktopApp } from '../lib/desktop-app-queries';
import { useDesktopCli, useDesktopFrontend, useDesktopUpdates } from '../lib/desktop-state';
import { machineName } from '../lib/session';
import { Row } from './about-updates';

function updateText(state: DesktopUpdateState): string {
  if (state.not_applied_version) {
    return `Update did not apply: Ops Console is still on ${state.version}. Install ${state.not_applied_version} again.`;
  }
  switch (state.status) {
    case 'disabled':
      return state.blocker ?? 'This copy cannot update itself.';
    case 'checking':
      return 'Checking for updates…';
    case 'available':
      return state.error
        ? `${state.available_version} is available. ${state.error}`
        : `${state.available_version} is available.`;
    case 'downloading':
      return `Downloading ${state.available_version} (${state.progress ?? 0}%).`;
    case 'downloaded':
      return `${state.available_version} is ready. Restart to install it.`;
    case 'error':
      return `Could not check for updates: ${state.error ?? ''}`;
    case 'up_to_date':
      return 'Current version of the application.';
    default:
      return 'Checks for updates in the background.';
  }
}

/**
 * Settings › About in the Desktop app: its own version and update, the ops-console command, the Custom frontend and
 * Restart the Daemon. Nothing in a browser tab.
 */
export function AboutDesktop() {
  const bridge = desktopBridge();
  const updates = useDesktopUpdates();
  const cli = useDesktopCli();
  const frontend = useDesktopFrontend();
  const [restarting, setRestarting] = useState(false);
  if (!bridge) return null;
  const cliState = cli.state;
  const active = frontend.state?.active;
  const saved = frontend.state?.saved;
  return (
    // The app's Check for Updates… menu item opens Settings › About here and runs the check.
    <div id="desktop-app" className="scroll-mt-6">
      <Section title="Desktop app" sub="This app's own version, the ops-console command, and the frontend it shows.">
        <div className="divide-y divide-line rounded-lg border border-line bg-card">
          {updates && (
            <Row title={`Version ${updates.version} (${updates.channel})`} text={updateText(updates)}>
              {updates.status === 'downloaded' ? (
                <Button variant="primary" className="px-3 py-1.25 text-xs" onClick={() => bridge.updates?.install()}>
                  Restart
                </Button>
              ) : updates.status === 'available' ? (
                <Button className="px-3 py-1.25 text-xs" onClick={() => void bridge.updates?.download()}>
                  Download
                </Button>
              ) : updates.status === 'disabled' ? (
                <a
                  href={`https://github.com/${RELEASE_REPO}/releases`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-md border border-divider bg-card px-3 py-1.25 text-xs text-text no-underline hover:bg-neutral-200"
                >
                  Releases
                </a>
              ) : (
                <Button
                  className="px-3 py-1.25 text-xs"
                  disabled={updates.status === 'checking' || updates.status === 'downloading'}
                  onClick={() => void bridge.updates?.check()}
                >
                  {updates.status === 'checking'
                    ? 'Checking…'
                    : updates.status === 'downloading'
                      ? 'Downloading…'
                      : 'Check for Updates'}
                </Button>
              )}
            </Row>
          )}
          {bridge.cli && cliState && (
            <Row
              title="ops-console command"
              text={
                <>
                  {cliState.command === null
                    ? 'Install the console to use the ops-console command.'
                    : cliState.shadowed_by
                      ? `Another ops-console at ${cliState.shadowed_by} runs first in a new terminal; Ops Console leaves it in place.`
                      : cliState.on_path
                        ? 'Run the console from any terminal as ops-console.'
                        : cliState.link
                          ? `Installed at ${cliState.link}, which is not on your PATH yet.`
                          : 'Run the console from any terminal as ops-console.'}
                  {cliState.path_setup?.added && (
                    <span className="block">Added to {cliState.path_setup.file}. Open a new terminal to use it.</span>
                  )}
                  {(cliState.problem ?? cli.error) && (
                    <span role="alert" className="block text-warn">
                      {cliState.problem ?? cli.error}
                    </span>
                  )}
                </>
              }
            >
              <div className="flex gap-1.5">
                {cliState.path_setup && !cliState.path_setup.added && (
                  <Button className="px-3 py-1.25 text-xs" onClick={() => void cli.run(bridge.cli?.addToPath)}>
                    Add to PATH
                  </Button>
                )}
                {cliState.command !== null &&
                  (cliState.link ? (
                    <Button className="px-3 py-1.25 text-xs" onClick={() => void cli.run(bridge.cli?.remove)}>
                      Remove
                    </Button>
                  ) : (
                    <Button
                      className="px-3 py-1.25 text-xs"
                      disabled={cliState.shadowed_by !== null}
                      onClick={() => void cli.run(bridge.cli?.install)}
                    >
                      Install
                    </Button>
                  ))}
              </div>
            </Row>
          )}
          {bridge.frontend && frontend.state && (
            <Row
              title="Frontend"
              text={
                active?.kind === 'server'
                  ? `A Custom frontend from the development server at ${active.url}.`
                  : active?.kind === 'folder'
                    ? `A Custom frontend from the build folder ${active.path}.`
                    : saved
                      ? `The daemon's own UI: the saved Custom frontend (${saved.kind === 'server' ? saved.url : saved.path}) is unavailable.`
                      : "The daemon's own UI. A Custom frontend runs with your permissions: use only code you trust."
              }
            >
              <div className="flex gap-1.5">
                <Button className="px-3 py-1.25 text-xs" onClick={() => bridge.frontend?.choose()}>
                  Use Custom Frontend…
                </Button>
                {saved && (
                  <Button className="px-3 py-1.25 text-xs" onClick={() => bridge.frontend?.restoreBundled()}>
                    Restore Bundled Frontend
                  </Button>
                )}
              </div>
            </Row>
          )}
          {bridge.restartDaemon && (
            <Row
              title="Daemon"
              text="Stops and starts the daemon through the installed command. Runs going carry on after it."
            >
              <Button
                className="px-3 py-1.25 text-xs"
                disabled={restarting}
                onClick={() => {
                  setRestarting(true);
                  void bridge.restartDaemon?.().finally(() => setRestarting(false));
                }}
              >
                {restarting ? 'Restarting…' : 'Restart the Daemon'}
              </Button>
            </Row>
          )}
        </div>
      </Section>
    </div>
  );
}

/**
 * Settings › About outside the Desktop app: the Desktop app on the console's machine, from its report, with Check,
 * Download or Restart to update as its state allows. Absent while no app reports.
 */
export function AboutDesktopElsewhere() {
  const inApp = desktopBridge() !== null;
  const app = useDesktopApp(!inApp).data;
  const ask = useRequestDesktopApp();
  if (inApp || !app) return null;
  const { state } = app;
  const button = (action: DesktopAppAction, label: string, primary = false) => (
    <Button
      variant={primary ? 'primary' : undefined}
      className="px-3 py-1.25 text-xs"
      disabled={ask.isPending}
      onClick={() => ask.mutate(action)}
    >
      {label}
    </Button>
  );
  return (
    <Section
      title={`Desktop app on ${machineName()}`}
      sub="The Desktop app's own update on the console's machine. It does what you ask here within five seconds."
    >
      <div className="divide-y divide-line rounded-lg border border-line bg-card">
        <Row title={`Version ${state.version} (${state.channel})`} text={updateText(state)}>
          {state.status === 'downloaded'
            ? button(DesktopAppAction.Install, 'Restart to update', true)
            : state.status === 'available'
              ? button(DesktopAppAction.Download, 'Download')
              : state.status === 'disabled'
                ? null
                : state.status === 'checking' || state.status === 'downloading'
                  ? (
                      <Button className="px-3 py-1.25 text-xs" disabled>
                        {state.status === 'checking' ? 'Checking…' : 'Downloading…'}
                      </Button>
                    )
                  : button(DesktopAppAction.Check, 'Check for Updates')}
        </Row>
        {ask.error && (
          <p role="alert" className="px-4 py-2 text-xs text-warn">
            {ask.error.message}
          </p>
        )}
      </div>
    </Section>
  );
}
