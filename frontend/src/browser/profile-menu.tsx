import { type BrowserProfile, INCOGNITO_PROFILE, SESSION_PROFILE } from '@ops-console/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { PersonIcon } from '../components/ui/icons';
import { useBrowserProfiles, useChooseProfile, useClearProfile, useCreateProfile } from '../lib/browser-queries';
import { useClearBrowserData } from '../lib/queries';
import { settingsTabPath } from '../settings/tabs';
import { MenuButton, MenuHeading, MenuItem } from './menu-button';

/** What the operator asked for, waiting on the confirm dialog. */
type Asked = { kind: 'choose'; profile: string; name: string } | { kind: 'clear' };

/** A cookie jar's name as the menu and its dialogs say it. */
export function profileName(choice: string, profiles: BrowserProfile[]): string {
  if (choice === SESSION_PROFILE) return "This Session's own";
  if (choice === INCOGNITO_PROFILE) return 'Incognito';
  return profiles.find((profile) => profile.id === choice)?.name ?? 'A deleted profile';
}

/**
 * The toolbar's cookie profile menu: the Session's own jar, Incognito (nothing kept after its Chrome closes), or a named
 * profile shared with the Sessions that pick it; a new profile; clearing the jar in use; and Settings › Browser to
 * manage them. Switching closes the Session's tabs, so it asks first, as clearing does.
 */
export function ProfileMenu({ sessionId, profile }: { sessionId: string; profile: string }) {
  const profiles = useBrowserProfiles();
  const choose = useChooseProfile(sessionId);
  const create = useCreateProfile();
  const clearSession = useClearBrowserData(sessionId);
  const clearProfile = useClearProfile();
  const navigate = useNavigate();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const list = profiles.data ?? [];
  const current = profileName(profile, list);
  const named = profile !== SESSION_PROFILE && profile !== INCOGNITO_PROFILE;
  const clearing = named ? clearProfile : clearSession;
  // A profile made a moment ago is not in the list yet, so its name comes with it.
  const ask = (choice: string, name = profileName(choice, list)) => setAsked({ kind: 'choose', profile: choice, name });
  const done = () => {
    choose.reset();
    clearing.reset();
    setAsked(null);
  };

  return (
    <>
      <MenuButton
        label="Cookie profile"
        title={`Cookies: ${current}`}
        icon
        width="w-64"
        menuChildren={(close) => (
          <>
            <MenuHeading>Cookies</MenuHeading>
            {[SESSION_PROFILE, INCOGNITO_PROFILE].map((choice) => (
              <MenuItem
                key={choice}
                selected={profile === choice}
                hint={choice === INCOGNITO_PROFILE ? 'kept by none' : undefined}
                onClick={() => {
                  close();
                  if (profile !== choice) ask(choice);
                }}
              >
                {profileName(choice, list)}
              </MenuItem>
            ))}
            {list.map((one) => (
              <MenuItem
                key={one.id}
                selected={profile === one.id}
                hint={`${one.cookies} cookies`}
                onClick={() => {
                  close();
                  if (profile !== one.id) ask(one.id);
                }}
              >
                {one.name}
              </MenuItem>
            ))}
            {profiles.isError && (
              <p role="alert" className="m-0 px-2.5 py-1 text-xs text-accent-700">
                {profiles.error.message}
              </p>
            )}
            <MenuItem onClick={() => setNaming(!naming)}>New profile…</MenuItem>
            {naming && (
              <form
                className="flex items-center gap-1.5 px-2.5 py-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  const typed = name.trim();
                  if (typed === '') return;
                  create.mutate(typed, {
                    onSuccess: (made) => {
                      setName('');
                      setNaming(false);
                      close();
                      ask(made.id, made.name);
                    },
                  });
                }}
              >
                <input
                  aria-label="Profile name"
                  placeholder="Work, Staging…"
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="min-w-0 flex-1 rounded-md border border-divider bg-bg px-2 py-1 text-xs text-text outline-none focus:border-accent-400"
                />
                <button
                  type="submit"
                  disabled={create.isPending}
                  className="cursor-pointer rounded-md border border-divider bg-card px-2.5 py-1 text-xs font-semibold shadow-sm hover:bg-neutral-200 disabled:opacity-50"
                >
                  Add
                </button>
              </form>
            )}
            {create.isError && (
              <p role="alert" className="m-0 px-2.5 py-1 text-xs text-accent-700">
                {create.error.message}
              </p>
            )}
            <MenuHeading>This profile</MenuHeading>
            <MenuItem
              onClick={() => {
                close();
                setAsked({ kind: 'clear' });
              }}
            >
              {named ? `Clear ${current}'s cookies` : "Clear this Session's cookies"}
            </MenuItem>
            <MenuItem
              onClick={() => {
                close();
                navigate(settingsTabPath('browser'));
              }}
            >
              Manage profiles…
            </MenuItem>
          </>
        )}
      >
        <PersonIcon />
      </MenuButton>
      {asked?.kind === 'choose' && (
        <ConfirmDialog
          title={`Use ${asked.name}?`}
          action="Switch"
          pending={choose.isPending}
          error={choose.error?.message}
          onConfirm={() => choose.mutate(asked.profile, { onSuccess: done })}
          onCancel={done}
        >
          This Session's tabs close, and the next tab opens with{' '}
          {asked.profile === INCOGNITO_PROFILE
            ? 'no cookies; none are kept after its Chrome closes.'
            : asked.profile === SESSION_PROFILE
              ? "this Session's own cookies."
              : `${asked.name}'s cookies, shared with every Session that uses it.`}
        </ConfirmDialog>
      )}
      {asked?.kind === 'clear' && (
        <ConfirmDialog
          title={named ? `Clear ${current}'s cookies?` : "Clear this Session's cookies?"}
          action="Clear"
          pending={clearing.isPending}
          error={clearing.error?.message}
          onConfirm={() =>
            named
              ? clearProfile.mutate(profile, { onSuccess: done })
              : clearSession.mutate(undefined, { onSuccess: done })
          }
          onCancel={done}
        >
          {named
            ? `Every site signed in with ${current} forgets it, in every Session that uses it.`
            : "Every site this Session signed in to forgets it, and the pages' stored data and cache go. Other Sessions are not touched."}
        </ConfirmDialog>
      )}
    </>
  );
}
