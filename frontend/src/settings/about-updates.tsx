import {
  RELEASE_CHANNEL_LABEL,
  RELEASE_REPO,
  ReleaseChannel,
  trackSwitchPlan,
  UpdateStatus,
  UpdateWhen,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Section } from '../app/page';
import { UpdateEverythingButton } from '../app/update-everything-button';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Segmented } from '../components/ui/segmented';
import { copyText } from '../lib/clipboard';
import { desktopBridge } from '../lib/desktop';
import { useDesktopUpdates } from '../lib/desktop-state';
import { useCheckUpdates, useInstallUpdate, useUpdates } from '../lib/queries';

export function Row({ title, text, children }: { title: ReactNode; text: ReactNode; children?: ReactNode }) {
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

/**
 * Settings › About: the console's version, its Update track and Update everything, as t3code's About updates. In the Desktop app the track moves the app and the daemon together.
 */
export function AboutUpdates() {
  const state = useUpdates().data?.data;
  const check = useCheckUpdates();
  const install = useInstallUpdate();
  const desktop = useDesktopUpdates();
  const [switching, setSwitching] = useState<ReleaseChannel | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  if (!state) return null;
  const managed = state.policy.message;
  const track = desktop?.channel ?? state.channel;
  const other = (channel: ReleaseChannel) => state.tracks[channel === ReleaseChannel.Stable ? 'stable' : 'nightly'];
  const dev = state.status === UpdateStatus.Dev;
  const disabled = state.status === UpdateStatus.Disabled;
  const plan = (target: ReleaseChannel) =>
    trackSwitchPlan({
      target,
      current: state.current,
      channel: state.channel,
      daemonUpdates: !dev && !disabled,
      // The check Update track starts reads the target's newest build; until it answers, the plan waits.
      found: check.isPending ? undefined : other(target),
      desktopChannel: desktop?.channel ?? null,
    });
  const switchPlan = switching ? plan(switching) : null;
  // A Desktop app on another track than its daemon: the daemon is the one left behind.
  const behind = desktop && desktop.channel !== state.channel && !dev && !disabled ? desktop.channel : null;
  const downloads = state.latest?.url ?? `https://github.com/${RELEASE_REPO}/releases`;
  const openDownloads = (
    <>
      {' '}
      <a className="text-accent-700 underline" href={downloads} target="_blank" rel="noreferrer">
        Open downloads
      </a>
    </>
  );
  const copyVersion = () =>
    void copyText(state.current).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });

  const confirmSwitch = async (channel: ReleaseChannel) => {
    setSwitchError(null);
    try {
      if (plan(channel).desktop) await desktopBridge()?.updates?.setChannel(channel);
      if (plan(channel).daemon) {
        // The daemon follows its version's track: moving back to Stable from a nightly is a downgrade it allows here.
        await install.mutateAsync({ when: UpdateWhen.Idle, channel, allow_downgrade: true });
      }
      setSwitching(null);
    } catch (error) {
      setSwitchError((error as Error).message);
    }
  };

  return (
    <Section title="Ops Console" sub="The daemon's version and its update track.">
      <div className="divide-y divide-line rounded-lg border border-line bg-card">
        {(state.policy.organization || managed) && (
          <Row
            title="Organization"
            text={
              state.policy.organization
                ? `${state.policy.organization} manages Ops Console on this machine.${managed ? ` ${managed}` : ''}`
                : managed
            }
          >
            {state.policy.support_url && (
              <a
                className="rounded-md border border-line px-3 py-1.25 text-xs font-semibold no-underline hover:bg-surface"
                href={state.policy.support_url}
                target="_blank"
                rel="noreferrer"
              >
                Get help
              </a>
            )}
          </Row>
        )}
        <Row
          title={
            <button
              type="button"
              className="cursor-copy border-0 bg-transparent p-0 font-semibold text-inherit"
              title="Copy the version"
              aria-label={copied ? 'Version copied' : `Version ${state.current}, copy`}
              onClick={copyVersion}
            >
              Version {state.current}
              {copied && <span className="ml-2 text-xs font-normal text-neutral-700">Copied</span>}
            </button>
          }
          text={
            dev ? (
              'A development build does not update itself.'
            ) : disabled ? (
              (managed ?? 'Updates are turned off on this machine.')
            ) : state.rolled_back ? (
              <>
                {state.error}
                {openDownloads}
              </>
            ) : state.latest && state.status === UpdateStatus.Available ? (
              <>
                {state.latest.version} is available.{openDownloads}
              </>
            ) : state.error ? (
              <>
                {state.error}
                {openDownloads}
              </>
            ) : (
              'Current version of the daemon.'
            )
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
              : behind
                ? `This app is on ${RELEASE_CHANNEL_LABEL[behind]}; the daemon still runs ${state.current} (${RELEASE_CHANNEL_LABEL[state.channel]}).`
                : desktop
                  ? 'Moves this app and the daemon together. Nightly builds come out several times a day.'
                  : 'The daemon follows the track of the version it runs. Nightly builds come out several times a day.'
          }
        >
          {behind && (
            <Button
              className="px-3 py-1.25 text-xs"
              onClick={() => {
                setSwitching(behind);
                check.mutate(behind);
              }}
            >
              Review
            </Button>
          )}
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
      {switching && switchPlan && (
        <ConfirmDialog
          title={`Switch to ${RELEASE_CHANNEL_LABEL[switching]}?`}
          action={`Switch to ${RELEASE_CHANNEL_LABEL[switching]}`}
          pending={install.isPending}
          disabled={switchPlan.looking || switchPlan.blocked !== null}
          error={switchError ?? switchPlan.blocked}
          onCancel={() => setSwitching(null)}
          onConfirm={() => void confirmSwitch(switching)}
        >
          {switchPlan.looking ? (
            <p className="m-0 text-[13px]">Looking for the newest {RELEASE_CHANNEL_LABEL[switching]} build…</p>
          ) : (
            switchPlan.daemon &&
            switchPlan.blocked === null && (
              <p className="m-0 text-[13px]">
                {`The newest ${RELEASE_CHANNEL_LABEL[switching]} build is ${other(switching)?.version}. The daemon installs it once no agent run is going, keeping a copy of its database; it goes back to ${state.current} if the new version does not start.`}
              </p>
            )
          )}
          {switchPlan.note && <p className="m-0 mt-2 text-[13px]">{switchPlan.note}</p>}
          {switchPlan.desktop && (
            <p className="m-0 mt-2 text-xs text-neutral-700">
              This app moves too. If Ops Console does not reopen after it restarts, open it again.
            </p>
          )}
        </ConfirmDialog>
      )}
    </Section>
  );
}
