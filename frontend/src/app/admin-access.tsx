import type { AdminAccess } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { useAdminAccess, useSetAdminAccess } from '../lib/queries';

/** The states in which Administrator access is on but waits for the operator. */
export const waitsForOperator = (state: AdminAccess['state']): boolean =>
  state === 'waiting_for_password' || state === 'not_working' || state === 'waiting_for_approval';

/**
 * What the operator does to make Administrator access work: the sudo password in a masked field (Linux, macOS), or
 * the UAC approval (Windows), and Turn off beside it.
 */
export function AdminAnswer({ admin, compact = false }: { admin: AdminAccess; compact?: boolean }) {
  const turn = useSetAdminAccess();
  const [password, setPassword] = useState('');
  const sudo = admin.mechanism === 'sudo';
  return (
    <div className="flex flex-col gap-1">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          turn.mutate(sudo ? { on: true, password } : { on: true }, { onSuccess: () => setPassword('') });
        }}
      >
        {sudo && (
          <input
            type="password"
            aria-label="Your sudo password"
            placeholder="Your sudo password"
            autoComplete="off"
            spellCheck={false}
            value={password}
            disabled={turn.isPending}
            onChange={(event) => setPassword(event.target.value)}
            className="w-56 border border-divider bg-card px-2 py-1 font-mono text-xs text-text"
          />
        )}
        <Button
          type="submit"
          variant="primary"
          className="px-3 py-1.25 text-xs"
          title={
            sudo
              ? 'Checks the password with sudo, then keeps it'
              : 'Windows asks to allow it, then the console restarts'
          }
          disabled={turn.isPending || (sudo && password === '')}
        >
          {sudo ? 'Save' : 'Approve (UAC)'}
        </Button>
        <button
          type="button"
          className={`cursor-pointer border-0 bg-transparent p-0 text-xs underline ${compact ? '' : 'text-neutral-700'}`}
          disabled={turn.isPending}
          onClick={() => turn.mutate({ on: false })}
        >
          Turn off
        </button>
      </form>
      {turn.error && (
        <div role="alert" className="text-accent-700 text-xs">
          {turn.error.message}
        </div>
      )}
    </div>
  );
}

/**
 * Above every page while Administrator access is on but waits for the operator's sudo password or UAC approval. Closing
 * it hides it until the page loads again.
 */
export function AdminAccessBanner() {
  const admin = useAdminAccess().data;
  const [closed, setClosed] = useState(false);
  if (!admin || closed || !waitsForOperator(admin.state)) return null;
  const sudo = admin.mechanism === 'sudo';
  return (
    <section
      aria-label="Administrator access"
      className="flex flex-none items-start gap-2.5 border-accent-300 border-b bg-accent-100 px-6 py-2.5 text-accent-900 text-xs"
    >
      <span aria-hidden className="mt-0.5 flex-none">
        ◐
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="font-semibold">
          {sudo
            ? 'Administrator access is on but needs your sudo password'
            : 'Administrator access is on but needs your approval'}
        </div>
        {admin.state === 'not_working' && <div>sudo no longer accepts the password the console keeps.</div>}
        <AdminAnswer admin={admin} compact />
      </div>
      <button
        type="button"
        aria-label="Close"
        title="Hides it until the page loads again"
        className="cursor-pointer border-0 bg-transparent p-0 text-sm leading-none text-accent-900"
        onClick={() => setClosed(true)}
      >
        ×
      </button>
    </section>
  );
}
