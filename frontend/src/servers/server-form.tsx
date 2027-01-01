import {
  AccessLevel,
  type CreateServer,
  createServerSchema,
  type Server,
  ServerAuth,
  type UpdateServer,
} from '@ops-console/shared';
import type { ReactNode, RefObject } from 'react';
import { Dropdown } from '../components/ui/dropdown';
import { FIELD, Field } from './server-parts';

/** The form as typed; a secret stays empty until the operator types a new one. */
export type ServerDraft = {
  name: string;
  address: string;
  port: string;
  user: string;
  auth: ServerAuth;
  keyPath: string;
  secret: string;
  passphrase: string;
  adminPassword: string;
  access: AccessLevel;
};

export const EMPTY_DRAFT: ServerDraft = {
  name: '',
  address: '',
  port: '',
  user: '',
  auth: ServerAuth.Agent,
  keyPath: '',
  secret: '',
  passphrase: '',
  adminPassword: '',
  access: AccessLevel.Write,
};

export const draftOf = (server: Server): ServerDraft => ({
  name: server.name,
  address: server.address,
  port: server.port === null ? '' : String(server.port),
  user: server.user ?? '',
  auth: server.auth,
  keyPath: server.key_path ?? '',
  secret: '',
  passphrase: '',
  adminPassword: '',
  access: server.access,
});

const holdsSecret = (auth: ServerAuth) => auth === ServerAuth.Key || auth === ServerAuth.Password;
const holdsKey = (auth: ServerAuth) => auth === ServerAuth.Key || auth === ServerAuth.KeyFile;

/** What the draft says; the secret fields only when one was typed. */
function bodyOf(draft: ServerDraft) {
  const { auth, secret, passphrase, adminPassword } = draft;
  return {
    name: draft.name.trim(),
    address: draft.address.trim(),
    port: draft.port.trim() === '' ? null : Number(draft.port),
    user: draft.user.trim() || null,
    auth,
    key_path: auth === ServerAuth.KeyFile ? draft.keyPath.trim() : null,
    access: draft.access,
    ...(holdsSecret(auth) && secret !== '' ? { secret } : {}),
    ...(holdsKey(auth) && passphrase !== '' ? { passphrase } : {}),
    ...(adminPassword === '' ? {} : { admin_password: adminPassword }),
  } satisfies CreateServer & UpdateServer;
}

const WHERE: Record<string, string> = {
  name: 'Name',
  address: 'Address',
  port: 'Port',
  user: 'User',
  key_path: 'Key file',
  admin_password: 'Administrator password',
};

/** The body to send, or the first thing wrong with the form in words. */
export function readDraft(draft: ServerDraft): { body: ReturnType<typeof bodyOf> } | { problem: string } {
  const body = bodyOf(draft);
  const read = createServerSchema.safeParse(body);
  if (read.success) return { body };
  const issue = read.error.issues[0];
  return { problem: `${WHERE[String(issue?.path[0])] ?? 'The form'}: ${issue?.message ?? 'not valid'}` };
}

const SIGN_INS = [
  {
    value: ServerAuth.Agent,
    label: 'My SSH setup',
    description: 'What ssh does in your terminal: ~/.ssh/config, the SSH agent and your default keys',
  },
  { value: ServerAuth.KeyFile, label: 'Key file', description: 'A private key on this machine, by its path' },
  { value: ServerAuth.Key, label: 'Pasted key', description: 'A private key, kept in the Keychain' },
  { value: ServerAuth.Password, label: 'Password', description: 'Kept in the Keychain' },
];

const ACCESS = [
  { value: AccessLevel.Write, label: 'Full access', description: 'The agent runs any command and never asks first' },
  { value: AccessLevel.Read, label: 'Read only', description: 'The agent reads the overview and container logs' },
  { value: AccessLevel.None, label: 'No access', description: 'Only you use this Server' },
];

export const STORED = 'Stored. Type a new one to replace it';

export const ADDRESS_HINT =
  'A host name, an IP address, or a Host from your ~/.ssh/config, which keeps its jump host and proxy.';

type Control =
  | 'name'
  | 'address'
  | 'port'
  | 'user'
  | 'keyPath'
  | 'secret'
  | 'passphrase'
  | 'adminPassword'
  | 'auth'
  | 'access';

/** Which controls a sign-in needs beside the ones every Server has. */
export const signInControls = (auth: ServerAuth): { key: Control; label: string; text: string }[] => [
  ...(auth === ServerAuth.KeyFile
    ? [{ key: 'keyPath' as const, label: 'Key file', text: 'The path of the private key on this machine.' }]
    : []),
  ...(auth === ServerAuth.Key
    ? [{ key: 'secret' as const, label: 'Private key', text: 'The whole file, first and last line included.' }]
    : []),
  ...(auth === ServerAuth.Password
    ? [{ key: 'secret' as const, label: 'Password', text: 'Kept in the Keychain. It is never shown again.' }]
    : []),
  ...(holdsKey(auth)
    ? [{ key: 'passphrase' as const, label: 'Passphrase (optional)', text: 'Only for a key that is locked with one.' }]
    : []),
];

/**
 * The control of each field, for Add server and for the Settings tab, which each lay them out their own way. `server`
 * is the one being edited.
 */
export function serverControls({
  draft,
  onChange,
  server,
  nameRef,
}: {
  draft: ServerDraft;
  onChange: (draft: ServerDraft) => void;
  server?: Server;
  nameRef?: RefObject<HTMLInputElement>;
}): Record<Control, ReactNode> {
  const set = (change: Partial<ServerDraft>) => onChange({ ...draft, ...change });
  // A stored secret belongs to the sign-in it was stored for.
  const same = server !== undefined && server.auth === draft.auth;
  const secretHint = same && server.secret_stored ? STORED : undefined;
  const text = (key: 'name' | 'address' | 'port' | 'user' | 'keyPath', label: string, placeholder: string) => (
    <input
      ref={key === 'name' ? nameRef : undefined}
      aria-label={label}
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      inputMode={key === 'port' ? 'numeric' : undefined}
      value={draft[key]}
      placeholder={placeholder}
      onChange={(event) => set({ [key]: event.target.value })}
      className={FIELD}
    />
  );
  const hidden = (key: 'secret' | 'passphrase' | 'adminPassword', label: string, placeholder?: string) => (
    <input
      type="password"
      aria-label={label}
      autoComplete="new-password"
      value={draft[key]}
      placeholder={placeholder}
      onChange={(event) => set({ [key]: event.target.value })}
      className={FIELD}
    />
  );
  return {
    name: text('name', 'Name', 'web-1'),
    address: text('address', 'Address', 'web-1.example.com'),
    port: text('port', 'Port', '22'),
    user: text('user', 'User', 'the one ssh would use'),
    keyPath: text('keyPath', 'Key file', '~/.ssh/id_ed25519'),
    secret:
      draft.auth === ServerAuth.Key ? (
        <textarea
          rows={4}
          aria-label="Private key"
          autoComplete="off"
          spellCheck={false}
          value={draft.secret}
          placeholder={secretHint ?? 'Paste the whole file, first and last line included'}
          onChange={(event) => set({ secret: event.target.value })}
          className={`${FIELD} resize-y`}
        />
      ) : (
        hidden('secret', 'Password', secretHint)
      ),
    passphrase: hidden('passphrase', 'Passphrase (optional)', same && server.passphrase_stored ? STORED : undefined),
    adminPassword: hidden(
      'adminPassword',
      'Administrator password',
      server?.admin_password_stored ? STORED : undefined,
    ),
    auth: (
      <Dropdown
        label="Sign-in"
        value={draft.auth}
        options={SIGN_INS}
        onChange={(auth) => set({ auth, secret: '', passphrase: '' })}
      />
    ),
    access: (
      <Dropdown label="Access Level" value={draft.access} options={ACCESS} onChange={(access) => set({ access })} />
    ),
  };
}

/** The fields of a new Server, one under the other. */
export function ServerFields(props: Parameters<typeof serverControls>[0]) {
  const controls = serverControls(props);
  return (
    <div className="flex flex-col gap-3">
      <Field label="Name">{controls.name}</Field>
      <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-3">
        <Field label="Address">{controls.address}</Field>
        <Field label="Port">{controls.port}</Field>
      </div>
      <p className="-mt-1.5 mb-0 text-xs text-neutral-700">{ADDRESS_HINT}</p>
      <Field label="User">{controls.user}</Field>
      <div className="flex flex-col gap-1 text-xs">
        <span className="font-semibold text-text">Sign-in</span>
        {controls.auth}
      </div>
      {signInControls(props.draft.auth).map(({ key, label }) => (
        <Field key={key} label={label}>
          {controls[key]}
        </Field>
      ))}
      <div className="flex flex-col gap-1 text-xs">
        <span className="font-semibold text-text">Access Level</span>
        {controls.access}
      </div>
    </div>
  );
}
