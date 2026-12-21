import { AgentCliInstall, AgentCliStatus, ReleaseChannel, UpdateStatus, UpdateWhen } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Section } from '../app/page';
import { UpdateEverythingButton } from '../app/update-everything-button';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { desktopBridge } from '../lib/desktop';
import { useDesktopUpdates } from '../lib/desktop-state';
import {
  useAgentCliAutoUpdate,
  useAgentClis,
  useCheckAgentClis,
  useCheckUpdates,
  useInstallUpdate,
  useUpdateAgentCli,
  useUpdates,
} from '../lib/queries';

export function Row({ title, text, children }: { title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs break-words text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

const INSTALL_NAMES: Record<AgentCliInstall, string> = {
  [AgentCliInstall.Homebrew]: 'Homebrew',
  [AgentCliInstall.Npm]: 'npm',
  [AgentCliInstall.Pnpm]: 'pnpm',
  [AgentCliInstall.Bun]: 'Bun',
  [AgentCliInstall.Yarn]: 'Yarn',
  [AgentCliInstall.Volta]: 'Volta',
  [AgentCliInstall.Own]: 'its own updater',
  [AgentCliInstall.Manual]: 'by hand',
};

/**
 * Settings › About: the console's version, its Update track, Update everything and the agents' CLIs, as t3code's About
 * and Providers updates. In the Desktop app the track moves the app and the daemon together.
 */
export function AboutUpdates() {
  const state = useUpdates().data?.data;
  const check = useCheckUpdates();
  const install = useInstallUpdate();
  const desktop = useDesktopUpdates();
  const [switching, setSwitching] = useState<ReleaseChannel | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  if (!state) return null;
  const managed = state.policy.message;
  const track = desktop?.channel ?? state.channel;
  const other = (channel: ReleaseChannel) => state.tracks[channel === ReleaseChannel.Stable ? 'stable' : 'nightly'];
  const dev = state.status === UpdateStatus.Dev;
  const disabled = state.status === UpdateStatus.Disabled;

  const confirmSwitch = async (channel: ReleaseChannel) => {
    setSwitchError(null);
    try {
      if (desktop) await desktopBridge()?.updates?.setChannel(channel);
      if (!dev && !disabled && channel !== state.channel) {
        // The daemon follows its version's track: moving back to Stable from a nightly is a downgrade it allows here.
        await install.mutateAsync({ when: UpdateWhen.Idle, channel, allow_downgrade: true });
      }
      setSwitching(null);
    } catch (error) {
      setSwitchError((error as Error).message);
    }
  };

  return (
    <Section title="Ops Console" sub="The daemon's version, its update track, and the agents' CLIs.">
      <div className="divide-y divide-line rounded-lg border border-line bg-card">
        {managed && <Row title="Organization" text={managed} />}
        <Row
          title={`Version ${state.current}`}
          text={
            dev
              ? 'A development build does not update itself.'
              : disabled
                ? (managed ?? 'Updates are turned off on this machine.')
                : state.rolled_back
                  ? state.error
                  : state.latest && state.status === UpdateStatus.Available
                    ? `${state.latest.version} is available.`
                    : state.error
                      ? state.error
                      : 'Current version of the daemon.'
          }
        >
          {!dev && !disabled && (
            <Button className="px-3 py-1.25 text-xs" disabled={check.isPending} onClick={() => check.mutate(undefined)}>
              {check.isPending && <Spinner />}
              {check.isPending ? 'Checking…' : 'Check for Updates'}
            </Button>
          )}
        </Row>
        <Row
          title="Update track"
          text={
            !state.policy.allow_nightly
              ? `${managed ?? 'Nightly builds are turned off on this machine.'} Nightly builds are not available; stay on Stable.`
              : desktop && desktop.channel !== state.channel
                ? `The daemon still runs ${state.current} (${state.channel}).`
                : desktop
                  ? 'Moves this app and the daemon together. Nightly builds come out several times a day.'
                  : 'The daemon follows the track of the version it runs. Nightly builds come out several times a day.'
          }
        >
          <Segmented
            label="Update track"
            hideLabel
            value={track}
            options={[
              { value: ReleaseChannel.Stable, label: 'Stable' },
              {
                value: ReleaseChannel.Nightly,
                label: 'Nightly',
                disabled: !state.policy.allow_nightly,
                title: state.policy.allow_nightly ? undefined : (managed ?? undefined),
              },
            ]}
            onChange={(channel) => {
              setSwitching(channel);
              check.mutate(channel);
            }}
          />
        </Row>
        <div className="px-5 py-4">
          <UpdateEverythingButton wide />
        </div>
      </div>
      {switching && (
        <ConfirmDialog
          title={`Switch to ${switching === ReleaseChannel.Stable ? 'Stable' : 'Nightly'}?`}
          action={`Switch to ${switching === ReleaseChannel.Stable ? 'Stable' : 'Nightly'}`}
          pending={install.isPending}
          error={switchError}
          onCancel={() => setSwitching(null)}
          onConfirm={() => void confirmSwitch(switching)}
        >
          <p className="m-0 text-[13px]">
            {other(switching)
              ? `The newest ${switching} build is ${other(switching)?.version}. The daemon installs it once no agent run is going, keeping a copy of its database; it goes back to ${state.current} if the new version does not start.`
              : `Looking for the newest ${switching} build…`}
          </p>
          {desktop && (
            <p className="m-0 mt-2 text-xs text-neutral-700">
              This app moves too. If Ops Console does not reopen after it restarts, open it again.
            </p>
          )}
        </ConfirmDialog>
      )}
      <AgentClisRows />
    </Section>
  );
}

/** Each agent CLI's version and the newest, Update by how it was installed, and the automatic option. */
function AgentClisRows() {
  const clis = useAgentClis().data;
  const check = useCheckAgentClis();
  const update = useUpdateAgentCli();
  const auto = useAgentCliAutoUpdate();
  if (!clis) return null;
  return (
    <div className="mt-6 divide-y divide-line rounded-lg border border-line bg-card">
      {clis.clis.map((cli) => (
        <Row
          key={cli.id}
          title={`${cli.name} CLI`}
          text={
            <>
              {cli.status === AgentCliStatus.Missing
                ? 'Not installed on this machine.'
                : `${cli.version ?? 'version unknown'}${cli.latest ? `, newest ${cli.latest}` : ''}. Installed with ${cli.install ? INSTALL_NAMES[cli.install] : 'an unknown tool'}${cli.command ? `: ${cli.command}` : ''}.`}
              {cli.manual && cli.status === AgentCliStatus.Behind && (
                <span className="block">Update it with {cli.manual}</span>
              )}
              {cli.last && (
                <span role={cli.last.ok ? undefined : 'alert'} className={`block ${cli.last.ok ? '' : 'text-warn'}`}>
                  {cli.last.message}
                </span>
              )}
            </>
          }
        >
          {cli.command !== null && cli.status !== AgentCliStatus.Missing && (
            <Button
              className="px-3 py-1.25 text-xs"
              disabled={cli.updating || cli.runs_going > 0}
              title={cli.runs_going > 0 ? 'Runs are using it: finish or stop them first' : undefined}
              onClick={() => update.mutate(cli.id)}
            >
              {cli.updating && <Spinner />}
              {cli.updating ? 'Updating…' : cli.status === AgentCliStatus.Behind ? 'Update now' : 'Update'}
            </Button>
          )}
        </Row>
      ))}
      <Row
        title="Update agent CLIs automatically"
        text="Installs a newer CLI once it has been out a day and no agent is working. Pinned or manually installed CLIs are left alone."
      >
        <Toggle label="Update agent CLIs automatically" checked={clis.auto_update} onChange={(on) => auto.mutate(on)} />
      </Row>
      <div className="flex justify-end px-5 py-3">
        <Button className="px-3 py-1.25 text-xs" disabled={check.isPending} onClick={() => check.mutate()}>
          {check.isPending ? 'Checking…' : 'Check the CLIs again'}
        </Button>
      </div>
    </div>
  );
}
