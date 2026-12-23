import {
  AGENT_NAME,
  AGENT_SIGN_INS,
  Agent,
  type ClaudeAccount,
  ErrorCode,
  type LocalToolId,
  SignInVia,
} from '@ops-console/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { AGENT_BRAND, BrandIcon } from '../components/ui/brand-icon';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Segmented } from '../components/ui/segmented';
import { ApiError } from '../lib/api';
import {
  queryKeys,
  useAddAccount,
  useCancelLogin,
  useInstallLocalTools,
  useLocalTools,
  useStartLogin,
  useSubmitSignInCode,
} from '../lib/queries';
import { AGENTS } from './options';

const MODE_NAME: Record<SignInVia, string> = {
  [SignInVia.Browser]: 'Browser sign-in',
  [SignInVia.Link]: 'Sign-in link',
  [SignInVia.ApiKey]: 'API key',
};

const OPTION_LABEL: Record<SignInVia, string> = {
  [SignInVia.Browser]: 'Sign in in this browser',
  [SignInVia.Link]: 'Get a sign-in link',
  [SignInVia.ApiKey]: 'Add an API key',
};

/** What each sign-in option does, as its tip. Claude Code signs in through Anthropic, by its own CLI. */
function optionTitle(agent: Agent, via: SignInVia): string {
  const name = AGENT_NAME[agent];
  if (agent === Agent.Claude) {
    return via === SignInVia.Link
      ? "Get a link to sign in from any browser, yours or someone else's, then paste back the code Anthropic shows"
      : "Open Anthropic's sign-in in a browser tab on this machine";
  }
  switch (via) {
    case SignInVia.Browser:
      return `Open ${name}'s sign-in page in a new tab of this browser`;
    case SignInVia.Link:
      return `Get ${name}'s sign-in page to open on any device, this machine or another`;
    case SignInVia.ApiKey:
      return `Save an API key from ${name}'s platform; the console checks it once before keeping it`;
  }
}

/** Where DeepSeek's API keys are made. */
const API_KEYS_PAGE: Partial<Record<Agent, string>> = { [Agent.DeepSeek]: 'https://platform.deepseek.com/api_keys' };

/** Where the OAuth client secret of an agent whose sign-in takes one is published. */
const CLIENT_SECRET_SOURCE: Partial<Record<Agent, { where: string; url: string }>> = {
  [Agent.Gemini]: {
    where: "Gemini CLI's source, packages/core/src/code_assist/oauth2.ts (OAUTH_CLIENT_SECRET)",
    url: 'https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/code_assist/oauth2.ts',
  },
  [Agent.Antigravity]: {
    where: "CLIProxyAPI's source, internal/auth/antigravity/constants.go (ClientSecret)",
    url: 'https://github.com/router-for-me/CLIProxyAPI/blob/main/internal/auth/antigravity/constants.go',
  },
};

/** An agent's sign-in dialog: the account it signs in (none yet for an API key not saved), and how. */
export type SignInDialogState = {
  agent: Agent;
  accountId: string | null;
  via: SignInVia;
  /** The browser sign-in found its loopback port taken: the daemon's message. */
  portBusy?: string;
  /** The sign-in takes an OAuth client secret and none is saved on this machine yet. */
  needsSecret?: boolean;
  /** The agent's CLI is not installed on this machine yet (Cursor's `cursor-agent`). */
  needsTool?: boolean;
  /** The Display name picked in Name it first, for an account the dialog adds itself (an API key). */
  displayName?: string;
};

/** The CLI an agent's sign-in and runs need on this machine, which the console installs with Homebrew. */
const AGENT_TOOL: Partial<Record<Agent, { id: LocalToolId; name: string; formula: string }>> = {
  [Agent.Cursor]: { id: 'cursor-agent', name: 'cursor-agent', formula: 'brew install --cask cursor-cli' },
};

/**
 * Starts a sign-in: adds an account first unless `accountId` names one, then signs it in the way picked. Claude Code
 * keeps its CLI's own flows (a link opens `onClaudeLink`). For the other agents, the browser sign-in opens a blank tab
 * at once, inside the click, so no pop-up blocker stops it, and sends it to the provider's page once the daemon names
 * it; a link, an API key, a blocked tab or a busy port open the sign-in dialog through `onDialog`.
 */
export function useBeginSignIn({
  onClaudeLink,
  onDialog,
}: {
  onClaudeLink: (id: string) => void;
  onDialog: (state: SignInDialogState) => void;
}) {
  const add = useAddAccount();
  const login = useStartLogin();
  const begin = (agent: Agent, via: SignInVia, accountId?: string, displayName?: string) => {
    if (via === SignInVia.ApiKey) {
      return onDialog({ agent, accountId: accountId ?? null, via, ...(displayName ? { displayName } : {}) });
    }
    const tab = agent !== Agent.Claude && via === SignInVia.Browser ? window.open('about:blank', '_blank') : null;
    // Promises, not the mutate callbacks: the row that started a sign-in is redrawn as it waits, and a callback of a
    // component gone by then never runs.
    const go = (id: string) =>
      login.mutateAsync({ id, via }).then(
        ({ data }) => {
          if (agent === Agent.Claude) {
            if (via === SignInVia.Link) onClaudeLink(id);
            return;
          }
          const url = data.sign_in_link?.url;
          if (via === SignInVia.Browser && tab && url) {
            tab.opener = null;
            tab.location.href = url;
            return;
          }
          tab?.close();
          onDialog({ agent, accountId: id, via });
        },
        (error: unknown) => {
          tab?.close();
          if (error instanceof ApiError && error.code === ErrorCode.PortBusy) {
            onDialog({ agent, accountId: id, via, portBusy: error.message });
          }
          // The daemon removed the new account the sign-in was for: the secret comes first, then an account.
          if (error instanceof ApiError && error.code === ErrorCode.ClientSecretMissing) {
            onDialog({ agent, accountId: accountId ?? null, via, needsSecret: true });
          }
          // Likewise the agent's CLI: installed first, then the sign-in starts again.
          if (error instanceof ApiError && error.code === ErrorCode.ToolMissing) {
            onDialog({ agent, accountId: accountId ?? null, via, needsTool: true });
          }
        },
      );
    if (accountId) return void go(accountId);
    add.mutateAsync(displayName ? { agent, display_name: displayName } : agent).then(
      ({ data }) => go(data.account.id),
      () => tab?.close(),
    );
  };
  const shown = (error: Error | null) =>
    error instanceof ApiError &&
    (error.code === ErrorCode.PortBusy ||
      error.code === ErrorCode.ClientSecretMissing ||
      error.code === ErrorCode.ToolMissing)
      ? null
      : error;
  const failed = add.error ?? shown(login.error);
  return {
    begin,
    pending: add.isPending || login.isPending,
    error: failed === null ? null : add.error ? 'Could not add the account.' : failed.message,
  };
}

/** The agent's sign-in options as menu rows, in `AGENT_SIGN_INS` order. */
export function SignInOptions({
  agent,
  close,
  onPick,
}: {
  agent: Agent;
  close: () => void;
  onPick: (via: SignInVia) => void;
}) {
  return AGENT_SIGN_INS[agent].map((via) => (
    <MenuItem
      key={via}
      title={optionTitle(agent, via)}
      onClick={() => {
        close();
        onPick(via);
      }}
    >
      {OPTION_LABEL[via]}
    </MenuItem>
  ));
}

/**
 * One agent's card in Add an account, as CLIProxy's sign-in page draws it: its mark, its name and its sign-in methods,
 * or "Awaiting authorization" while one of its sign-ins waits. Its menu adds an account and starts the picked sign-in.
 */
function AddAccountCard({
  agent,
  waiting,
  paused,
  onClaudeLink,
  onDialog,
}: {
  agent: Agent;
  waiting: boolean;
  /** CLIProxy manages the agent's accounts. */
  paused: boolean;
  onClaudeLink: (id: string) => void;
  onDialog: (state: SignInDialogState) => void;
}) {
  const { begin, pending, error } = useBeginSignIn({ onClaudeLink, onDialog });
  const name = AGENT_NAME[agent];
  const [naming, setNaming] = useState(false);
  return (
    <li className="flex min-w-0 flex-col gap-1">
      {naming && (
        <NameFirstDialog
          agent={agent}
          onCancel={() => setNaming(false)}
          onStart={(via, displayName) => {
            setNaming(false);
            begin(agent, via, undefined, displayName);
          }}
        />
      )}
      <MenuButton
        label={`Add a ${name} account`}
        title={
          paused ? "CLIProxy manages every agent's accounts now. Turn off Use CLIProxy to add one here." : undefined
        }
        disabled={paused || pending}
        className="w-full"
        width="w-60"
        face="group flex w-full cursor-pointer items-center gap-3 rounded-xl border border-line bg-card px-4 py-3.5 text-left text-text shadow-sm transition-colors hover:border-divider hover:bg-neutral-100 aria-expanded:border-accent-400 disabled:cursor-not-allowed disabled:opacity-50"
        menuChildren={(close) => (
          <>
            <SignInOptions agent={agent} close={close} onPick={(via) => begin(agent, via)} />
            <hr className="my-1 border-0 border-t border-line" />
            <MenuItem
              title="Give the account its name before it signs in, then pick how it signs in"
              onClick={() => {
                close();
                setNaming(true);
              }}
            >
              Name it first…
            </MenuItem>
          </>
        )}
      >
        <BrandIcon brand={AGENT_BRAND[agent]} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-semibold">{name}</span>
          <span className={`truncate text-xs ${waiting ? 'text-accent-700' : 'text-neutral-700'}`}>
            {waiting ? '• Awaiting authorization' : AGENT_SIGN_INS[agent].map((via) => MODE_NAME[via]).join(' · ')}
          </span>
        </span>
        <span
          aria-hidden
          className="grid size-7 flex-none place-items-center rounded-full border border-divider text-base leading-none text-neutral-700 transition-colors group-hover:border-accent-400 group-hover:text-accent-700"
        >
          {pending ? <Spinner /> : '+'}
        </span>
      </MenuButton>
      {error && (
        <span role="alert" className="px-1 text-xs text-accent-700">
          {error}
        </span>
      )}
    </li>
  );
}

/**
 * Name it first: the Display name a new account shows by from the start, and how it signs in. Empty keeps the email
 * it signs in with.
 */
function NameFirstDialog({
  agent,
  onCancel,
  onStart,
}: {
  agent: Agent;
  onCancel: () => void;
  onStart: (via: SignInVia, displayName: string | undefined) => void;
}) {
  const ways = AGENT_SIGN_INS[agent];
  const [via, setVia] = useState<SignInVia>(ways[0] ?? SignInVia.Browser);
  const [typed, setTyped] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const name = typed.trim();
  return (
    <ConfirmDialog
      title={`Add ${/^[aeiou]/i.test(AGENT_NAME[agent]) ? 'an' : 'a'} ${AGENT_NAME[agent]} account`}
      action="Sign in"
      initialFocus={field}
      disabled={name.length > 60}
      onCancel={onCancel}
      onConfirm={() => onStart(via, name || undefined)}
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-xs font-semibold text-text">
          Account name
          <input
            ref={field}
            value={typed}
            maxLength={60}
            placeholder="Work, Personal…"
            onChange={(event) => setTyped(event.target.value)}
            className="min-w-0 rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px] font-normal text-text outline-none focus:border-accent-400"
          />
        </label>
        <span className="text-xs">
          Empty keeps the email it signs in with. You can rename it later in its settings.
        </span>
        {ways.length > 1 && (
          <Segmented
            label="Sign in by"
            value={via}
            options={ways.map((one) => ({ value: one, label: MODE_NAME[one], title: optionTitle(agent, one) }))}
            onChange={setVia}
          />
        )}
      </div>
    </ConfirmDialog>
  );
}

/** Add an account: one card per agent, in `AGENTS` order. */
export function AddAccountGrid({
  list,
  proxied,
  onClaudeLink,
  onDialog,
}: {
  list: ClaudeAccount[];
  proxied: boolean;
  onClaudeLink: (id: string) => void;
  onDialog: (state: SignInDialogState) => void;
}) {
  return (
    <section aria-label="Add an account" className="mb-8">
      <h3 className="m-0 mb-3 px-1 text-[15px]">Add an account</h3>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3 p-0">
        {AGENTS.map((agent) => (
          <AddAccountCard
            key={agent}
            agent={agent}
            waiting={list.some((account) => account.agent === agent && account.signing_in)}
            paused={proxied}
            onClaudeLink={onClaudeLink}
            onDialog={onDialog}
          />
        ))}
      </ul>
    </section>
  );
}

/** `4:59`: what is left until `iso`. */
function left(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(iso) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** A row with a value to copy: an address or a code. */
function CopyRow({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-bg py-1.5 pr-1.5 pl-3">
      {children}
      <Button
        className="flex-none px-2.5 py-1 text-xs"
        aria-label={copied ? 'Copied' : label}
        onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** `auth.openai.com/oauth/…` with the host in bold, the rest cut to fit. */
function Address({ url }: { url: string }) {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  return (
    <span className="min-w-0 flex-1 truncate font-mono text-xs">
      {parsed ? (
        <>
          <strong className="text-text">{parsed.host}</strong>
          <span className="text-neutral-700">{url.slice(parsed.origin.length)}</span>
        </>
      ) : (
        url
      )}
    </span>
  );
}

function OpenPage({ url, children }: { url: string; children: ReactNode }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 self-start rounded-lg bg-text px-3 py-1.5 text-xs font-semibold text-card no-underline hover:opacity-90"
    >
      {children}
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
        <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
      </svg>
    </a>
  );
}

const INPUT =
  'min-w-0 flex-1 rounded-lg border border-divider bg-card px-3 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400';

/** The API key form: the key goes to the daemon once and leaves this page's state as it is sent. */
function ApiKeyForm({ agent, onSave }: { agent: Agent; onSave: (key: string) => void }) {
  const [key, setKey] = useState('');
  const page = API_KEYS_PAGE[agent];
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const typed = key.trim();
        if (typed === '') return;
        setKey('');
        onSave(typed);
      }}
    >
      <p className="m-0 text-[13px] leading-relaxed text-neutral-700">
        {AGENT_NAME[agent]} has no sign-in: the console runs on an API key. It checks the key with one read-only
        request, then keeps it in the Keychain. It never comes back to this page.
      </p>
      <div className="flex gap-2">
        <input
          aria-label="API key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="sk-…"
          value={key}
          // biome-ignore lint/a11y/noAutofocus: the dialog opens to take the key
          autoFocus
          onChange={(event) => setKey(event.target.value)}
          className={INPUT}
        />
        <Button type="submit" variant="primary" className="flex-none px-3 py-1.5 text-xs" disabled={key.trim() === ''}>
          Save
        </Button>
      </div>
      {page && (
        <a href={page} target="_blank" rel="noreferrer" className="self-start text-xs font-semibold text-accent-700">
          Get a key on {AGENT_NAME[agent]}'s API keys page ↗
        </a>
      )}
    </form>
  );
}

/**
 * The one-time OAuth client secret of an agent whose sign-in takes one. The secret goes to the daemon with the sign-in
 * and leaves this page's state as it is sent; the daemon keeps it in the Keychain once the account signs in.
 */
function ClientSecretForm({ agent, onSave }: { agent: Agent; onSave: (secret: string) => void }) {
  const [secret, setSecret] = useState('');
  const source = CLIENT_SECRET_SOURCE[agent];
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const typed = secret.trim();
        if (typed === '') return;
        setSecret('');
        onSave(typed);
      }}
    >
      <p className="m-0 text-[13px] leading-relaxed text-neutral-700">
        {AGENT_NAME[agent]} signs in with Google through a published OAuth client, and Google wants its client secret
        too. Enter it once: the console keeps it in the Keychain after the first sign-in and uses it for every sign-in
        after.{source && ` It is in ${source.where}.`}
      </p>
      <div className="flex gap-2">
        <input
          aria-label="OAuth client secret"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="Client secret"
          value={secret}
          // biome-ignore lint/a11y/noAutofocus: the dialog opens to take the secret
          autoFocus
          onChange={(event) => setSecret(event.target.value)}
          className={INPUT}
        />
        <Button
          type="submit"
          variant="primary"
          className="flex-none px-3 py-1.5 text-xs"
          disabled={secret.trim() === ''}
        >
          Continue
        </Button>
      </div>
      {source && (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="self-start text-xs font-semibold text-accent-700"
        >
          Open where it is published ↗
        </a>
      )}
    </form>
  );
}

/**
 * The agent's CLI is missing: Install runs its fixed Homebrew command in the daemon, Homebrew's lines show as it
 * works, and Sign in starts once the CLI is found. Nothing installs without the click.
 */
function ToolInstall({ agent, onReady }: { agent: Agent; onReady: () => void }) {
  const tool = AGENT_TOOL[agent];
  const tools = useLocalTools();
  const install = useInstallLocalTools();
  const row = tools.data?.find((one) => one.id === tool?.id);
  if (!tool) return null;
  const busy = install.isPending || row?.installing === true;
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[13px] leading-relaxed text-neutral-700">
        {AGENT_NAME[agent]} signs in and runs through its own CLI, <code>{tool.name}</code>, which this machine does not
        have yet. Install puts it in with Homebrew (<code>{tool.formula}</code>).
      </p>
      {busy && (
        <div className="flex items-center gap-2 text-xs text-neutral-700">
          <Spinner /> {row?.output.at(-1) ?? 'Installing…'}
        </div>
      )}
      {row?.install_failed && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {row.detail ?? 'The install failed.'}
        </p>
      )}
      <div className="flex gap-2">
        {row?.found ? (
          <Button variant="primary" className="px-3 py-1.5 text-xs" onClick={onReady}>
            Sign in
          </Button>
        ) : (
          <Button
            variant="primary"
            className="px-3 py-1.5 text-xs"
            disabled={busy}
            onClick={() => install.mutate({ ids: [tool.id] })}
          >
            Install
          </Button>
        )}
      </div>
      {install.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {install.error.message}
        </p>
      )}
    </div>
  );
}

/** Link mode: the page to open anywhere, then the code to enter there, or the box for what to paste back. */
function LinkSteps({ account, url }: { account: ClaudeAccount; url: string }) {
  const submit = useSubmitSignInCode();
  const [pasted, setPasted] = useState('');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="text-[13px] font-semibold">Open the sign-in page, on this machine or any device</div>
        <CopyRow label="Copy the address" value={url}>
          <Address url={url} />
        </CopyRow>
        <OpenPage url={url}>Open sign-in page</OpenPage>
      </div>
      {account.sign_in_code && (
        <div className="flex flex-col gap-2">
          <div className="text-[13px] font-semibold">Enter this code there</div>
          <CopyRow label="Copy the code" value={account.sign_in_code}>
            <output
              aria-label="Sign-in code"
              className="min-w-0 flex-1 truncate py-1 font-mono text-2xl font-semibold tracking-[0.2em] text-text"
            >
              {account.sign_in_code}
            </output>
          </CopyRow>
        </div>
      )}
      {account.sign_in_paste && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (pasted.trim() === '') return;
            submit.mutate(
              { id: account.id, code: pasted.trim() },
              { onSuccess: () => setPasted(''), onError: () => setPasted('') },
            );
          }}
        >
          <label htmlFor="sign-in-paste" className="text-[13px] font-semibold">
            Paste the code or the address the page ended on
          </label>
          <div className="flex gap-2">
            <input
              id="sign-in-paste"
              autoComplete="off"
              spellCheck={false}
              value={pasted}
              disabled={submit.isPending}
              onChange={(event) => setPasted(event.target.value)}
              className={INPUT}
            />
            <Button
              type="submit"
              variant="primary"
              className="flex-none px-3 py-1.5 text-xs"
              disabled={submit.isPending || pasted.trim() === ''}
            >
              {submit.isPending && <Spinner />}
              Submit
            </Button>
          </div>
          {submit.error && (
            <div role="alert" className="text-xs text-accent-700">
              {submit.error.message}
            </div>
          )}
        </form>
      )}
    </div>
  );
}

const TITLE: Record<SignInVia, (name: string) => string> = {
  [SignInVia.Browser]: (name) => `Sign in to ${name}`,
  [SignInVia.Link]: (name) => `Sign in to ${name} by link`,
  [SignInVia.ApiKey]: (name) => `Add a ${name} API key`,
};

/**
 * The sign-in dialog of an agent other than Claude Code. It follows the account in the list, which `account.updated`
 * keeps current: the page and any code while the sign-in waits, a busy port with the link offered instead, or the
 * refusal once the account is gone, or the client secret a Google sign-in needs first. It closes itself when the
 * account signs in. Closing leaves the sign-in waiting in the account's row, whose Show sign-in opens it again, until
 * it runs out and the daemon removes an account that never signed in; Delete sign-in stops it now.
 */
export function ProviderSignInDialog({
  state,
  list,
  onState,
  onClose,
}: {
  state: SignInDialogState;
  list: ClaudeAccount[];
  onState: (state: SignInDialogState) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [now, setNow] = useState(Date.now());
  const { agent, via } = state;
  const name = AGENT_NAME[agent];
  const cancel = useCancelLogin();
  const add = useAddAccount();
  const login = useStartLogin();
  const restart = useBeginSignIn({ onClaudeLink: () => {}, onDialog: onState });
  const account = list.find((one) => one.id === state.accountId);
  // The account was in the list once: gone now, its sign-in ended without it.
  const seen = useRef(false);
  if (account) seen.current = true;
  // A key the daemon refuses at once can take the account away before the list ever showed it; a read of the list
  // made after the daemon took the key counts as having seen it.
  const [readAfterKey, setReadAfterKey] = useState(false);
  const gone = state.accountId !== null && (seen.current || readAfterKey) && !account;
  const client = useQueryClient();

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // Signed in once this sign-in has been seen waiting: an account signing in again is signed in before it starts.
  const waited = useRef(false);
  if (account?.signing_in) waited.current = true;
  useEffect(() => {
    if (waited.current && account?.signed_in && !account.signing_in) onClose();
  }, [account?.signed_in, account?.signing_in, onClose]);

  const saveKey = (key: string) => {
    const send = (id: string) =>
      login.mutate(
        { id, via: SignInVia.ApiKey, apiKey: key },
        {
          onSuccess: () => {
            waited.current = true;
            void client.refetchQueries({ queryKey: queryKeys.accounts }).then(() => setReadAfterKey(true));
          },
          onSettled: () => login.reset(),
        },
      );
    if (state.accountId) return send(state.accountId);
    add.mutate(state.displayName ? { agent, display_name: state.displayName } : agent, {
      onSuccess: ({ data }) => {
        seen.current = false;
        setReadAfterKey(false);
        onState({ ...state, accountId: data.account.id });
        send(data.account.id);
      },
    });
  };
  const saveSecret = (secret: string) => {
    const send = (id: string) =>
      login.mutate(
        { id, via, clientSecret: secret },
        {
          onSuccess: () => {
            waited.current = true;
            onState({ ...state, accountId: id, needsSecret: false });
          },
        },
      );
    if (state.accountId) return send(state.accountId);
    add.mutate(state.displayName ? { agent, display_name: state.displayName } : agent, {
      onSuccess: ({ data }) => {
        seen.current = false;
        send(data.account.id);
      },
    });
  };
  const stop = () => {
    if (!state.accountId) return onClose();
    cancel.mutate(state.accountId, { onSettled: onClose });
  };
  /** Skip for now: the sign-in stops and the account stays, not signed in, to sign in later from its row. */
  const skip = () => {
    if (!state.accountId) return onClose();
    cancel.mutate({ id: state.accountId, keep: true }, { onSettled: onClose });
  };
  const link = account?.sign_in_link ?? null;

  let body: ReactNode;
  if (state.needsTool) {
    body = (
      <ToolInstall
        agent={agent}
        onReady={() => {
          onState({ ...state, needsTool: false });
          restart.begin(agent, via, state.accountId ?? undefined);
        }}
      />
    );
  } else if (state.needsSecret && (state.accountId === null || (account && !account.signing_in))) {
    body = <ClientSecretForm agent={agent} onSave={saveSecret} />;
  } else if (state.portBusy && account && !account.signing_in) {
    body = (
      <div className="flex flex-col gap-3">
        <p role="alert" className="m-0 rounded-lg bg-accent-100 px-3 py-2 text-[13px] text-accent-900">
          {state.portBusy}
        </p>
        <p className="m-0 text-[13px] text-neutral-700">
          A sign-in link works without that port: open its page on this machine or any device.
        </p>
        <Button
          variant="primary"
          className="self-start px-3 py-1.5 text-xs"
          disabled={restart.pending}
          onClick={() => restart.begin(agent, SignInVia.Link, account.id)}
        >
          Get a sign-in link instead
        </Button>
      </div>
    );
  } else if (gone) {
    body =
      via === SignInVia.ApiKey ? (
        <div className="flex flex-col gap-3">
          <p role="alert" className="m-0 rounded-lg bg-accent-100 px-3 py-2 text-[13px] text-accent-900">
            {name} refused the API key.
          </p>
          <Button className="self-start px-3 py-1.5 text-xs" onClick={() => onState({ agent, via, accountId: null })}>
            Try another key
          </Button>
        </div>
      ) : (
        <p role="status" className="m-0 text-[13px] text-neutral-700">
          This sign-in ended: it was cancelled, or its page or code ran out of time. The new account was removed.
        </p>
      );
  } else if (via === SignInVia.ApiKey && (state.accountId === null || (account && !account.signing_in))) {
    body = <ApiKeyForm agent={agent} onSave={saveKey} />;
  } else if (!account || (account.signing_in && !link)) {
    body = (
      <div className="flex items-center gap-2 text-[13px] text-neutral-700">
        <Spinner /> {via === SignInVia.ApiKey ? `Checking the key with ${name}…` : `Starting the ${name} sign-in…`}
      </div>
    );
  } else if (!account.signing_in) {
    body = (
      <div className="flex flex-col gap-3 text-[13px] text-neutral-700">
        <p className="m-0">The sign-in stopped: it was cancelled or ran out of time.</p>
        <Button
          variant="primary"
          className="self-start px-3 py-1.5 text-xs"
          disabled={restart.pending}
          onClick={() => restart.begin(agent, via, account.id)}
        >
          Start again
        </Button>
      </div>
    );
  } else if (via === SignInVia.ApiKey) {
    body = (
      <div className="flex items-center gap-2 text-[13px] text-neutral-700">
        <Spinner /> Checking the key with {name}…
      </div>
    );
  } else if (via === SignInVia.Browser && link?.url) {
    body = (
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[13px] leading-relaxed text-neutral-700">
          Open {name}'s sign-in page in this browser and finish there. The page comes back to this machine, and the
          account signs in.
        </p>
        <OpenPage url={link.url}>Open sign-in page</OpenPage>
      </div>
    );
  } else if (link?.url) {
    body = <LinkSteps account={account} url={link.url} />;
  }
  const error = add.error ?? login.error ?? cancel.error ?? restart.error;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      data-slot="dialog"
      ref={dialog}
      aria-labelledby="provider-sign-in-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto w-[min(560px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <div className="flex items-center gap-3 px-5 pt-5 pb-1">
        <BrandIcon brand={AGENT_BRAND[agent]} />
        <div className="min-w-0 flex-1">
          <h2 id="provider-sign-in-title" className="m-0 font-heading text-base">
            {TITLE[via](name)}
          </h2>
          {account && <div className="truncate font-mono text-xs text-neutral-700">{account.label}</div>}
        </div>
        <Button icon className="size-8 rounded-full" aria-label="Close" onClick={onClose}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </Button>
      </div>
      <div className="flex flex-col gap-3 px-5 pt-3 pb-5">
        {body}
        {error && (
          <div role="alert" className="text-xs text-accent-700">
            {typeof error === 'string' ? error : error.message}
          </div>
        )}
      </div>
      {(account?.signing_in || ((state.portBusy || state.needsSecret) && account)) && (
        <div className="flex items-center gap-2 border-t border-line bg-surface/40 px-5 py-3 text-xs text-neutral-700">
          {account.signing_in && (
            <span className="size-1.75 flex-none animate-pulse rounded-full bg-accent" aria-hidden />
          )}
          <span>
            {account.signing_in
              ? `Waiting for the sign-in${link ? ` · ends in ${left(link.expires_at, now)}` : ''}`
              : 'Not signed in'}
          </span>
          <span className="flex-1" />
          {!account.signed_in && (
            <Button
              className="px-2.5 py-1 text-xs"
              title="Stop this sign-in and keep the account, not signed in, to sign in later"
              disabled={cancel.isPending}
              onClick={skip}
            >
              Skip for now
            </Button>
          )}
          <Button
            className="px-2.5 py-1 text-xs"
            title="Stop this sign-in. A new account that never signed in is removed."
            disabled={cancel.isPending}
            onClick={stop}
          >
            Delete sign-in
          </Button>
        </div>
      )}
    </dialog>
  );
}
