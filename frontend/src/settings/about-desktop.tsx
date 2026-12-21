import type { DesktopUpdateState } from '@ops-console/shared';
import { useState } from 'react';
import { z } from 'zod';
import { Section } from '../app/page';
import { OPEN_PULL_REQUESTS_KEY } from '../app/web-links';
import { Button } from '../components/ui/button';
import { Toggle } from '../components/ui/toggle';
import { desktopBridge } from '../lib/desktop';
import { useDesktopCli, useDesktopFrontend, useDesktopUpdates } from '../lib/desktop-state';
import { useStored } from '../lib/remember';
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
 * Settings › About in the Desktop app: its own version and update, the ops-console command, the Custom frontend, links
 * as the default browser and Restart the Daemon. Nothing in a browser tab.
 */
export function AboutDesktop() {
  const bridge = desktopBridge();
  const updates = useDesktopUpdates();
  const cli = useDesktopCli();
  const frontend = useDesktopFrontend();
  const [openPullRequests, setOpenPullRequests] = useStored(OPEN_PULL_REQUESTS_KEY, z.boolean(), true);
  const [restarting, setRestarting] = useState(false);
  if (!bridge) return null;
  const cliState = cli.state;
  const active = frontend.state?.active;
  const saved = frontend.state?.saved;
  return (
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
            ) : updates.status !== 'disabled' ? (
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
            ) : null}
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
        {bridge.onWebLink && (
          <Row
            title="Open pull requests in Ops Console"
            text="With Ops Console as the default browser (macOS: System Settings › Desktop & Dock), a pull request link of an imported Repo opens on its page; other links open in the Session's Browser panel."
          >
            <Toggle
              label="Open pull requests in Ops Console"
              checked={openPullRequests}
              onChange={setOpenPullRequests}
            />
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
  );
}
