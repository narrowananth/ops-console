import { type AgentCli, AgentCliInstall, AgentCliStatus } from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Toggle } from '../components/ui/toggle';
import {
  useAgentCliAutoUpdate,
  useAgentClis,
  useAgentCliUpdateChecks,
  useCheckAgentClis,
  useRemoveAgentCli,
  useUpdateAgentCli,
} from '../lib/queries';
import { ManagedSetting } from './managed-setting';
import { SettingRow as Row } from './setting-row';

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
 * Settings › Accounts › Agent CLIs: each agent CLI's version and the newest, Update by how it was installed, and the
 * automatic option, as t3code's Providers updates.
 */
export function AgentClisSection() {
  const clis = useAgentClis().data;
  const check = useCheckAgentClis();
  const update = useUpdateAgentCli();
  const auto = useAgentCliAutoUpdate();
  const checks = useAgentCliUpdateChecks();
  const remove = useRemoveAgentCli();
  const [removing, setRemoving] = useState<AgentCli | null>(null);
  if (!clis) return null;
  return (
    <Section title="Agent CLIs" sub="The agent programs on this machine, and how they stay up to date.">
      <div className="divide-y divide-line">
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
            {cli.remove_command !== null && cli.status !== AgentCliStatus.Missing && (
              <Button
                className="px-3 py-1.25 text-xs"
                disabled={cli.updating || cli.runs_going > 0}
                title={
                  cli.runs_going > 0 ? 'Runs are using it: finish or stop them first' : `Runs ${cli.remove_command}`
                }
                onClick={() => setRemoving(cli)}
              >
                Remove
              </Button>
            )}
          </Row>
        ))}
        <Row
          title="Check for newer agent CLIs"
          text="Looks up the newest release of each CLI every few hours. Off, the console looks only when you press Check the CLIs again."
        >
          <Toggle
            label="Check for newer agent CLIs"
            checked={clis.update_checks}
            onChange={(on) => checks.mutate(on)}
          />
        </Row>
        <Row
          setting="agent-cli-updates"
          title="Update agent CLIs automatically"
          text={
            clis.update_checks
              ? 'Installs a newer CLI once it has been out a day and no agent is working. Pinned or manually installed CLIs are left alone.'
              : 'Needs Check for newer agent CLIs on.'
          }
        >
          <ManagedSetting path="agent_cli_auto_update">
            <Toggle
              label="Update agent CLIs automatically"
              checked={clis.auto_update && clis.update_checks}
              disabled={!clis.update_checks}
              onChange={(on) => auto.mutate(on)}
            />
          </ManagedSetting>
        </Row>
        {remove.isError && (
          <p role="alert" className="m-0 px-5 py-3 text-xs text-accent-700">
            {remove.error.message}
          </p>
        )}
        {removing && (
          <ConfirmDialog
            title={`Remove the ${removing.name} CLI?`}
            action="Remove"
            pending={remove.isPending}
            onCancel={() => setRemoving(null)}
            onConfirm={() => remove.mutate(removing.id, { onSettled: () => setRemoving(null) })}
          >
            The console runs <code>{removing.remove_command}</code>. Accounts of {removing.name} that run this CLI can't
            start runs until it is installed again.
          </ConfirmDialog>
        )}
        <div className="flex justify-end px-5 py-3">
          <Button className="px-3 py-1.25 text-xs" disabled={check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? 'Checking…' : 'Check the CLIs again'}
          </Button>
        </div>
      </div>
    </Section>
  );
}
