import { type LinkedEnvironment, LinkState } from '@ops-console/shared';
import { useNavigate } from 'react-router-dom';
import { create } from 'zustand';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { Button } from '../components/ui/button';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import {
  useEnvironmentEvents,
  useLinkAction,
  useLinkedEnvironments,
  useOwnEnvironment,
} from '../lib/environment-queries';
import { activeEnvironment, switchEnvironment } from '../lib/environment-target';
import { remoteOrigin, sessionToken } from '../lib/session';
import { settingsTabPath } from '../settings/tabs';
import { AddEnvironmentDialog, type AddKind, PasswordForm } from './add-environment-dialog';
import { LINK_STATE, linkWhere, MachineIcon } from './environment-look';

type Adding = { kind: AddKind; host?: string | null; onLinked?: (link: LinkedEnvironment) => void };

/** The Add environment dialog, opened from the switcher, Settings, a Link request or the desktop menu. */
export const useEnvironmentUi = create<{ adding: Adding | null; add: (adding: Adding | null) => void }>((set) => ({
  adding: null,
  add: (adding) => set({ adding }),
}));

/** The environments a tab can show, in switcher order: this console first, then each connected link. */
export function switchTargets(links: LinkedEnvironment[]): (string | null)[] {
  return [null, ...links.filter((link) => link.state === LinkState.Connected).map((link) => link.id)];
}

/** The environment after the one shown, round to this console again; null when there is nowhere else to go. */
export function nextTarget(links: LinkedEnvironment[], current: string | null): string | null | undefined {
  const targets = switchTargets(links);
  if (targets.length < 2) return undefined;
  const at = targets.indexOf(current);
  return targets[(at + 1) % targets.length] ?? null;
}

const SWITCHER = 'data-environment-switcher';

/**
 * The Environment switcher at the top of the sidebar: the environment this tab shows, and a menu of this console and its
 * Linked environments, each with its state; an outdated one offers Update. `composer.host` opens it and
 * `composer.cycleHost` shows the next connected one. A Paired device reaches one console and has none.
 */
export function EnvironmentSwitcher({ collapsed }: { collapsed: boolean }) {
  const own = useOwnEnvironment().data;
  const links = useLinkedEnvironments().data ?? [];
  const action = useLinkAction();
  const add = useEnvironmentUi((state) => state.add);
  const navigate = useNavigate();
  const hostKey = useShortcutLabel('composer.host');
  const current = activeEnvironment();
  const shown = links.find((link) => link.id === current) ?? null;
  const loopback = sessionToken() !== null && !remoteOrigin();
  useEnvironmentEvents();
  useCommand(
    'composer.host',
    loopback ? () => document.querySelector<HTMLButtonElement>(`[${SWITCHER}] button`)?.click() : null,
  );
  useCommand(
    'composer.cycleHost',
    loopback
      ? () => {
          const next = nextTarget(links, current);
          if (next !== undefined) switchEnvironment(next);
        }
      : null,
  );
  if (!loopback || !own) return null;
  const label = shown ? shown.label : own.label;
  const look = shown ? LINK_STATE[shown.state] : null;
  const waiting = links.filter((link) => link.state === LinkState.NeedsPassword).length;
  return (
    <div {...{ [SWITCHER]: '' }} className={`flex-none px-3 pb-1 ${collapsed ? 'flex justify-center' : ''}`}>
      <MenuButton
        label={`Environment: ${label}`}
        title={`Switch environment${hostKey ? `  ${hostKey}` : ''}`}
        width="w-80"
        face={`flex h-9 cursor-pointer items-center gap-2 rounded-md border border-line bg-card text-[13px] text-text hover:border-divider ${
          collapsed ? 'w-10 justify-center' : 'w-full px-2.5'
        }`}
        menuChildren={(close) => (
          <>
            <div className="px-2.5 pt-1 pb-1 text-[10.5px] font-semibold tracking-[0.06em] text-neutral-600 uppercase">
              Environments
            </div>
            <MenuItem
              selected={current === null}
              hint="this console"
              onClick={() => {
                close();
                if (current !== null) switchEnvironment(null);
              }}
            >
              <MachineIcon kind={own.machine_kind} />
              <span className="min-w-0 flex-1 truncate text-left">{own.label}</span>
            </MenuItem>
            {links.map((link) => (
              <MenuItem
                key={link.id}
                selected={current === link.id}
                hint={
                  link.state === LinkState.Connected
                    ? link.outdated
                      ? `runs ${link.remote_version}`
                      : undefined
                    : LINK_STATE[link.state].label
                }
                title={`${linkWhere(link)}${link.error ? `: ${link.error}` : ''}`}
                disabled={link.state !== LinkState.Connected && current !== link.id}
                onClick={() => {
                  close();
                  if (current !== link.id) switchEnvironment(link.id);
                }}
              >
                <span aria-hidden className={`size-2 flex-none rounded-full ${LINK_STATE[link.state].dot}`} />
                <span className="min-w-0 flex-1 truncate text-left">{link.label}</span>
              </MenuItem>
            ))}
            {links
              .filter((link) => link.outdated && link.state === LinkState.Connected)
              .map((link) => (
                <MenuItem
                  key={`update-${link.id}`}
                  title={`Update ${link.label} from ${link.remote_version} to ${own.version}, once no run is going there`}
                  onClick={() => {
                    close();
                    action.mutate({ id: link.id, action: 'update' });
                  }}
                >
                  Update {link.label} to {own.version}
                </MenuItem>
              ))}
            <div className="my-1 border-t border-line" />
            <MenuItem
              onClick={() => {
                close();
                add({ kind: 'ssh' });
              }}
            >
              Add environment…
            </MenuItem>
            <MenuItem
              onClick={() => {
                close();
                navigate(settingsTabPath('environments'));
              }}
            >
              Manage environments
            </MenuItem>
          </>
        )}
      >
        {shown ? (
          <span aria-hidden className={`size-2 flex-none rounded-full ${look?.dot ?? ''}`} />
        ) : (
          <MachineIcon kind={own.machine_kind} />
        )}
        {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{label}</span>}
        {!collapsed && waiting > 0 && (
          <span className="flex-none rounded-full bg-accent-100 px-1.5 text-[10.5px] font-semibold text-accent-700">
            {waiting} waiting
          </span>
        )}
      </MenuButton>
    </div>
  );
}

/**
 * What the Environments ask of the whole page: the Add environment dialog, a password SSH waits for, and while the tab
 * shows a Linked environment, a line naming it with the way back.
 */
export function EnvironmentLayer() {
  const adding = useEnvironmentUi((state) => state.adding);
  const add = useEnvironmentUi((state) => state.add);
  const links = useLinkedEnvironments().data ?? [];
  const own = useOwnEnvironment().data;
  const current = activeEnvironment();
  const shown = links.find((link) => link.id === current);
  const asking = adding === null ? links.find((link) => link.state === LinkState.NeedsPassword) : undefined;
  return (
    <>
      {current !== null && (
        <div
          role="status"
          className="flex flex-none items-center gap-2 border-b border-line bg-accent-100 px-6 py-1.5 text-xs text-accent-700"
        >
          <span className="min-w-0 flex-1 truncate">
            Showing <strong>{shown?.label ?? 'a Linked environment'}</strong>
            {shown && shown.state !== LinkState.Connected && ` · ${LINK_STATE[shown.state].label}`}
            {shown?.error && ` · ${shown.error}`}
          </span>
          <Button className="px-2.5 py-0.5 text-xs" onClick={() => switchEnvironment(null)}>
            Back to {own?.label ?? 'this console'}
          </Button>
        </div>
      )}
      {asking && (
        <div className="flex flex-none items-start gap-3 border-b border-line bg-surface px-6 py-2">
          <span className="pt-2 text-xs font-semibold">{asking.label}</span>
          <div className="min-w-0 flex-1">
            <PasswordForm link={asking} />
          </div>
        </div>
      )}
      {adding && (
        <AddEnvironmentDialog
          initialKind={adding.kind}
          initialHost={adding.host}
          onLinked={adding.onLinked}
          onClose={() => add(null)}
        />
      )}
    </>
  );
}
