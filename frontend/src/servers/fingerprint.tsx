import type { Server } from '@ops-console/shared';
import { Button, Spinner } from '../components/ui/button';
import { useTrustServer } from '../lib/server-queries';
import { Failure } from './server-parts';

/** The fingerprint a Server waits with, and what the operator should make of it. */
export function FingerprintNote({ server }: { server: Server }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {server.fingerprint === null ? (
        <p className="m-0">
          This is the first time the console reaches {server.name}. It shows this fingerprint. Nothing signs in until
          you trust it.
        </p>
      ) : (
        <>
          <p className="m-0">
            {server.name} shows another fingerprint than the one you trusted. That happens when the machine was set up
            again. If it was not, another machine may be answering at its address.
          </p>
          <Print label="You trusted">{server.fingerprint}</Print>
        </>
      )}
      <Print label="It shows">{server.seen_fingerprint}</Print>
      <p className="m-0">
        To compare, run <code className="font-mono">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code> on the
        machine.
      </p>
    </div>
  );
}

function Print({ label, children }: { label: string; children: string | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-semibold text-text">{label}</span>
      <code className="font-mono text-xs break-all text-text">{children}</code>
    </div>
  );
}

/** On a Server whose fingerprint waits: what it shows, and Trust. */
export function FingerprintBanner({ server }: { server: Server }) {
  const trust = useTrustServer();
  const { seen_fingerprint: seen } = server;
  if (seen === null) return null;
  const changed = server.fingerprint !== null;
  return (
    <section
      aria-label="Fingerprint"
      className={`mx-auto mt-4 flex w-[calc(100%-4rem)] max-w-[1336px] flex-none flex-wrap items-end gap-4 rounded-xl border shadow-sm px-4 py-3 text-[13px] ${
        changed ? 'border-accent-300 bg-accent-100 text-accent-900' : 'border-line bg-card text-neutral-800'
      }`}
    >
      <div className="min-w-0 flex-[1_1_24rem]">
        <FingerprintNote server={server} />
        {trust.error && <Failure>{trust.error.message}</Failure>}
      </div>
      <Button
        variant={changed ? 'secondary' : 'primary'}
        className="px-3 py-1.5 text-xs"
        disabled={trust.isPending}
        onClick={() => trust.mutate({ id: server.id, fingerprint: seen })}
      >
        {trust.isPending && <Spinner />}
        {changed ? 'Trust the new one' : 'Trust'}
      </Button>
    </section>
  );
}
