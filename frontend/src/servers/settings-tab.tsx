import { AdminKind, type Server, ServerAuth, ServerPlatform } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { IconButton } from '../components/ui/icon-button';
import { CopyIcon } from '../components/ui/icons';
import { copyText } from '../lib/clipboard';
import { useDeleteServer, useServerAdmin, useUpdateServer } from '../lib/server-queries';
import { SettingRow } from '../settings/setting-row';
import { ADDRESS_HINT, draftOf, readDraft, serverControls, signInControls } from './server-form';
import { Column, Failure, isReady } from './server-parts';

const Control = ({ narrow = false, children }: { narrow?: boolean; children: ReactNode }) => (
  <div className={`max-w-full flex-none ${narrow ? 'w-28' : 'w-96'}`}>{children}</div>
);

/** How the console reaches the Server and what the agent may do there, the trusted fingerprint, and Delete. */
export function SettingsTab({ server }: { server: Server }) {
  const navigate = useNavigate();
  const update = useUpdateServer(server.id);
  const remove = useDeleteServer(server.id);
  const admin = useServerAdmin(server.id);
  const [draft, setDraft] = useState(() => draftOf(server));
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(server));
  const controls = serverControls({ draft, onChange: setDraft, server });
  const save = () => {
    const read = readDraft(draft);
    if ('problem' in read) return setProblem(read.problem);
    setProblem(null);
    admin.reset();
    update.mutate(read.body, {
      onSuccess: (saved) => {
        // The secret leaves the page once it is stored.
        setDraft(draftOf(saved));
        if (read.body.admin_password !== undefined && isReady(saved)) admin.mutate();
      },
    });
  };
  const discard = () => {
    setProblem(null);
    update.reset();
    setDraft(draftOf(server));
  };
  const error = problem ?? update.error?.message;
  return (
    <Column>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && !update.isPending) save();
        }}
      >
        <Section title="Connection" sub="Where the machine is, and what the console calls it">
          <div className="divide-y divide-line">
            <SettingRow wrap title="Name" text="How you and the agent refer to it.">
              <Control>{controls.name}</Control>
            </SettingRow>
            <SettingRow wrap title="Address" text={ADDRESS_HINT}>
              <Control>{controls.address}</Control>
            </SettingRow>
            <SettingRow
              wrap
              title="Port"
              text="Empty means the port ssh would use, 22 unless your SSH config says otherwise."
            >
              <Control narrow>{controls.port}</Control>
            </SettingRow>
          </div>
        </Section>
        <Section title="Sign-in" sub="How the console proves who you are to the machine">
          <div className="divide-y divide-line">
            <SettingRow wrap title="User" text="The account on the machine. Terminals and the agent work as this user.">
              <Control>{controls.user}</Control>
            </SettingRow>
            <SettingRow wrap title="Sign in with" text="A stored key or password stays in this machine's Keychain.">
              <Control>{controls.auth}</Control>
            </SettingRow>
            {signInControls(draft.auth).map(({ key, label, text }) => (
              <SettingRow key={key} wrap title={label} text={text}>
                <Control>{controls[key]}</Control>
              </SettingRow>
            ))}
          </div>
        </Section>
        <Administrator server={server} control={controls.adminPassword} admin={admin} />
        <Section title="Agent" sub="What an agent in a Session may do on this Server">
          <SettingRow wrap title="Access Level" text="Full access runs any command there without asking you first.">
            <Control>{controls.access}</Control>
          </SettingRow>
        </Section>
        {(changed || error || update.isPending) && (
          <div className="sticky bottom-4 z-1 mb-8 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-popover px-4 py-3 shadow-lg">
            <div className="min-w-0 flex-1 text-[13px]">
              {error ? (
                <Failure>{error}</Failure>
              ) : update.isPending ? (
                'Saving, then checking the Server…'
              ) : (
                'You have changes that are not saved.'
              )}
            </div>
            <Button className="px-3 py-1.5 text-xs" disabled={update.isPending} onClick={discard}>
              Discard
            </Button>
            <Button
              type="submit"
              variant="primary"
              className="px-3 py-1.5 text-xs"
              disabled={!changed || update.isPending}
            >
              {update.isPending && <Spinner />}
              Save
            </Button>
          </div>
        )}
        <span role="status" className="sr-only">
          {update.isSuccess && !changed ? 'Saved' : ''}
        </span>
      </form>
      {server.fingerprint !== null && (
        <Section title="Fingerprint" sub="How the console knows it reached the same machine">
          <SettingRow
            title="Trusted fingerprint"
            text="A new address or port asks for its fingerprint again."
            note={<span className="break-all text-text">{server.fingerprint}</span>}
          >
            <IconButton label="Copy the fingerprint" onClick={() => void copyText(server.fingerprint ?? '')}>
              <CopyIcon />
            </IconButton>
          </SettingRow>
        </Section>
      )}
      <Section title="Delete">
        <SettingRow
          wrap
          title="Delete this Server"
          text="The console forgets it, with its stored sign-in, history and open terminals. The machine is not touched."
        >
          <Button className="px-3 py-1.5 text-xs text-accent-700" onClick={() => setAsking(true)}>
            Delete server
          </Button>
        </SettingRow>
      </Section>
      {asking && (
        <ConfirmDialog
          title={`Delete ${server.name}?`}
          action="Delete"
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate('/servers', { replace: true }) })}
          onCancel={() => {
            remove.reset();
            setAsking(false);
          }}
        >
          The console forgets it, with its stored sign-in, history and open terminals. The machine itself is not
          touched.
        </ConfirmDialog>
      )}
    </Column>
  );
}

const ADMIN_KINDS: Record<Exclude<AdminKind, AdminKind.None>, string> = {
  [AdminKind.Root]: 'Yes. The user it signs in with is an administrator.',
  [AdminKind.Sudo]: 'Yes. sudo asks this user for no password.',
  [AdminKind.Password]: 'Yes. sudo takes the password the console has.',
};

/** How a restart, an update and an agent's administrator command get their rights on the machine. */
function Administrator({
  server,
  control,
  admin,
}: {
  server: Server;
  control: ReactNode;
  admin: ReturnType<typeof useServerAdmin>;
}) {
  const forget = useUpdateServer(server.id);
  const windows = server.overview?.platform === ServerPlatform.Windows;
  const answer = admin.data;
  return (
    <Section title="Administrator" sub="For restarts, updates and the agent's administrator commands">
      <div className="divide-y divide-line">
        {!windows && (
          <SettingRow
            wrap
            title="Administrator password"
            text={
              server.auth === ServerAuth.Password
                ? 'What sudo asks for. Empty uses the password it signs in with.'
                : 'What sudo asks for. Not needed for root, or when sudo asks for none. Kept in the Keychain.'
            }
            note={forget.error && <Failure>{forget.error.message}</Failure>}
          >
            {server.admin_password_stored && (
              <Button
                className="px-3 py-1.5 text-xs"
                disabled={forget.isPending}
                onClick={() => forget.mutate({ admin_password: null }, { onSuccess: () => admin.reset() })}
              >
                {forget.isPending && <Spinner />}
                Forget
              </Button>
            )}
            <Control>{control}</Control>
          </SettingRow>
        )}
        <SettingRow
          wrap
          title="Administrator rights"
          text={
            <span role="status">
              {admin.error ? (
                <Failure>{admin.error.message}</Failure>
              ) : !answer ? (
                windows ? (
                  'On Windows the user it signs in with has to be an administrator.'
                ) : (
                  'Tries sudo on the machine, and changes nothing.'
                )
              ) : answer.kind === AdminKind.None ? (
                <Failure>No. {answer.detail}</Failure>
              ) : (
                ADMIN_KINDS[answer.kind]
              )}
            </span>
          }
        >
          <Button
            className="px-3 py-1.5 text-xs"
            disabled={admin.isPending || !isReady(server)}
            onClick={() => admin.mutate()}
          >
            {admin.isPending && <Spinner />}
            Check
          </Button>
        </SettingRow>
      </div>
    </Section>
  );
}
