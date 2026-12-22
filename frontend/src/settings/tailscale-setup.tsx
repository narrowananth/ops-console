import { type LocalTool, type TailscaleCheck, TailscaleState } from '@ops-console/shared';
import { type ReactNode, useEffect, useRef } from 'react';
import { BrandIcon } from '../components/ui/brand-icon';
import { Button, Spinner } from '../components/ui/button';
import { CodeBlock } from '../components/ui/code-block';
import { Commands, InstallOutput } from '../integrations/local-tools';
import { useInstallLocalTools, useLocalTools } from '../lib/queries';
import { useOpenTailscale } from '../lib/remote-queries';

const SMALL = 'px-3 py-1.25 text-xs';
const STEP = 'm-0 text-xs text-neutral-700';

const WHAT_FOR =
  'Tailscale joins this machine and your other devices in one private network, your tailnet. The console then answers them at an HTTPS address only that network reaches.';

/** A command to run in a terminal on the console's machine, with Copy. */
function Command({ text }: { text: string }) {
  return (
    <CodeBlock
      text={text}
      tone="light"
      className="m-0 overflow-auto rounded bg-neutral-200/60 px-2 py-1 font-mono text-[11px] whitespace-pre-wrap break-all text-neutral-800"
    />
  );
}

/**
 * What to do on this OS to start Tailscale and sign in. macOS: its app, which the console can open. Linux: its service,
 * then `tailscale up`. Windows: its app from the Start menu, or `tailscale up`.
 */
function NextStep({ check }: { check: TailscaleCheck }) {
  const open = useOpenTailscale();
  const signIn = check.state === TailscaleState.SignedOut;
  if (check.platform === 'darwin') {
    return (
      <div className="flex flex-col gap-2">
        <p className={STEP}>
          Open Tailscale, allow its network extension if macOS asks, then{' '}
          {signIn ? 'sign in from its menu bar icon.' : 'sign in and Connect from its menu bar icon.'}
        </p>
        <div className="flex items-center gap-2">
          <Button className={SMALL} onClick={() => open.mutate()} disabled={open.isPending}>
            {open.isPending && <Spinner />}
            Open Tailscale
          </Button>
        </div>
        {open.error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {open.error.message}
          </p>
        )}
      </div>
    );
  }
  if (check.platform === 'linux') {
    return (
      <div className="flex flex-col gap-2">
        <p className={STEP}>
          {signIn
            ? 'Run this in a terminal, then open the address it prints to sign in:'
            : 'Run this in a terminal to start its service and sign in, then open the address it prints:'}
        </p>
        <Command text={signIn ? 'sudo tailscale up' : 'sudo systemctl enable --now tailscaled\nsudo tailscale up'} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className={STEP}>
        Open Tailscale from the Start menu and sign in, or run this in a terminal and open the address it prints:
      </p>
      <Command text="tailscale up" />
    </div>
  );
}

/** Install Tailscale with the console: its progress and the installer's last lines, or why it failed. */
function Install({ tool }: { tool: LocalTool | undefined }) {
  const install = useInstallLocalTools();
  if (tool === undefined) return <p className={STEP}>Looking for Tailscale on this machine…</p>;
  const busy = install.isPending || tool.installing || tool.queued;
  if (!tool.installable) {
    return (
      <div className="flex flex-col gap-2">
        {tool.hint && <p className={STEP}>{tool.hint}.</p>}
        <Commands tool={tool} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          className={SMALL}
          disabled={busy}
          onClick={() => install.mutate({ ids: ['tailscale'] })}
        >
          {busy && <Spinner />}
          {busy ? 'Installing Tailscale…' : tool.install_failed ? 'Try the install again' : 'Install Tailscale'}
        </Button>
        {busy && tool.output.length > 0 && (
          <span className="min-w-0 flex-1 truncate text-xs text-neutral-700">{tool.output.at(-1)}</span>
        )}
      </div>
      {tool.install_failed && (
        <>
          <p role="alert" className="m-0 text-xs text-accent-700">
            {tool.detail ?? 'The install failed.'}
          </p>
          <InstallOutput tool={tool} />
          {tool.commands.length > 0 && (
            <>
              <p className={STEP}>
                The installer may ask for an administrator password: turn Administrator access on, or run it in a
                terminal.
              </p>
              <Commands tool={tool} />
            </>
          )}
        </>
      )}
      {install.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {install.error.message}
        </p>
      )}
    </div>
  );
}

const TITLES: Record<Exclude<TailscaleState, TailscaleState.Running>, string> = {
  [TailscaleState.Missing]: 'Install Tailscale',
  [TailscaleState.Stopped]: 'Start Tailscale',
  [TailscaleState.SignedOut]: 'Sign in to Tailscale',
};

const STATE_LINES: Record<Exclude<TailscaleState, TailscaleState.Running>, string> = {
  [TailscaleState.Missing]: 'This machine does not have Tailscale yet.',
  [TailscaleState.Stopped]: 'Tailscale is installed on this machine but not running.',
  [TailscaleState.SignedOut]: 'Tailscale runs on this machine, but no one is signed in.',
};

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="mx-5 my-4 flex flex-col gap-3 rounded-lg border border-line bg-card px-4 py-3.5"
    >
      <div className="flex items-center gap-2.5">
        <BrandIcon brand="tailscale" size="sm" />
        <h3 className="m-0 font-heading text-sm font-semibold text-text">{title}</h3>
      </div>
      {children}
    </section>
  );
}

/**
 * The steps from no Tailscale to a running, signed-in one, shown when the operator picked Tailscale and it could not
 * serve. Check again reads Tailscale's state; once it runs, `onReady` turns Remote access on through it.
 */
export function TailscaleSetup({
  check,
  checking,
  error,
  onCheckAgain,
}: {
  check: TailscaleCheck | undefined;
  checking: boolean;
  error: string | null;
  onCheckAgain: () => void;
}) {
  const tools = useLocalTools();
  const tool = tools.data?.find((one) => one.id === 'tailscale');
  const missing = check?.state === TailscaleState.Missing;
  // The install ended with Tailscale found: read its state again, which moves the card on to starting and signing in.
  const installed = missing && tool?.found === true;
  const checkAgain = useRef(onCheckAgain);
  checkAgain.current = onCheckAgain;
  useEffect(() => {
    if (installed) checkAgain.current();
  }, [installed]);

  if (check === undefined) {
    return (
      <Card title="Tailscale">
        {error === null ? (
          <p className={`${STEP} flex items-center gap-2`}>
            <Spinner /> Checking Tailscale on this machine…
          </p>
        ) : (
          <>
            <p role="alert" className="m-0 text-xs text-accent-700">
              Could not check Tailscale: {error}
            </p>
            <div>
              <Button className={SMALL} onClick={onCheckAgain} disabled={checking}>
                Check again
              </Button>
            </div>
          </>
        )}
      </Card>
    );
  }
  if (check.state === TailscaleState.Running) return null;
  return (
    <Card title={TITLES[check.state]}>
      <p className={STEP}>
        {WHAT_FOR} {STATE_LINES[check.state]}
        {check.detail && ` ${check.detail}`}
      </p>
      {missing ? <Install tool={tool} /> : <NextStep check={check} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={missing ? 'secondary' : 'primary'}
          className={SMALL}
          onClick={onCheckAgain}
          disabled={checking}
        >
          {checking && <Spinner />}
          Check again
        </Button>
        <span className="text-xs text-neutral-700">
          {missing
            ? 'Installed it another way? Check again.'
            : 'Once Tailscale runs and you are signed in, Check again turns Remote access on through it.'}
        </span>
      </div>
    </Card>
  );
}
