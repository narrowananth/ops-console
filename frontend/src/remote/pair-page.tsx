import { ErrorCode } from '@ops-console/shared';
import { type FormEvent, useId, useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { ApiError } from '../lib/api';
import { pair } from '../lib/remote-queries';
import { machineName } from '../lib/session';
import { takePairNote } from './device-approval';

const FIELD =
  'w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400';

/** A name for this browser, from its user agent: "Mac · Safari". The operator may edit it; it is not authorization. */
export function deviceNameFrom(userAgent: string): string {
  const os = /iPhone/.test(userAgent)
    ? 'iPhone'
    : /iPad/.test(userAgent)
      ? 'iPad'
      : /Android/.test(userAgent)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(userAgent)
          ? 'Mac'
          : /Windows/.test(userAgent)
            ? 'Windows'
            : /CrOS/.test(userAgent)
              ? 'Chromebook'
              : /Linux/.test(userAgent)
                ? 'Linux'
                : 'Browser';
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : null;
  return browser === null ? os : `${os} · ${browser}`;
}

/** The code a pairing link carries in its fragment, which never reaches a server. */
function codeFromFragment(): string {
  return new URLSearchParams(window.location.hash.slice(1)).get('code') ?? '';
}

/**
 * The Pair page, served to anyone on the Remote port: swaps a Pairing code for a Device token kept in this browser,
 * then opens the console, or the wait for approval when the console requires it.
 */
export function PairPage() {
  const machine = machineName();
  const [code, setCode] = useState(codeFromFragment);
  const [name, setName] = useState(() => deviceNameFrom(navigator.userAgent));
  const [error, setError] = useState<string | null>(null);
  const [note] = useState(takePairNote);
  const [busy, setBusy] = useState(false);
  const codeId = useId();
  const nameId = useId();
  const errorId = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await pair(code.trim(), name.trim());
      // The fragment held the secret: out of the address bar and history, then into the console.
      window.history.replaceState(null, '', '/');
      window.location.assign('/');
    } catch (failure) {
      setBusy(false);
      setError(
        failure instanceof ApiError && failure.code === ErrorCode.RateLimited
          ? 'Too many wrong codes. Wait a minute and try again.'
          : failure instanceof ApiError && failure.code === ErrorCode.PairingCodeInvalid
            ? `That code is wrong, used or expired. Make a new one on ${machine}.`
            : failure instanceof ApiError
              ? failure.message
              : `Can't reach ${machine}.`,
      );
    }
  };

  return (
    <div className="flex flex-1 items-center justify-center p-4">
      <form
        onSubmit={(event) => void submit(event)}
        aria-label="Pair this device"
        className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-line bg-card px-6 py-5 shadow-sm"
      >
        <div>
          <h1 className="m-0 text-[17px]">Pair with {machine}</h1>
          <p className="m-0 mt-1 text-xs text-neutral-700">
            Make a code on {machine} under Settings › Remote access, or with <code>ops-console pair</code>.
          </p>
        </div>
        {note && (
          <p role="status" className="m-0 text-xs text-accent-700">
            {note}
          </p>
        )}
        <label htmlFor={codeId} className="flex flex-col gap-1 text-xs font-semibold">
          Pairing code
          <input
            id={codeId}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoComplete="one-time-code"
            spellCheck={false}
            required
            aria-invalid={error !== null}
            aria-describedby={error ? errorId : undefined}
            className={`${FIELD} font-mono`}
            placeholder="K7QF-M2XP-9H"
          />
        </label>
        <label htmlFor={nameId} className="flex flex-col gap-1 text-xs font-semibold">
          Device name
          <input
            id={nameId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
            required
            className={FIELD}
          />
        </label>
        {error && (
          <p id={errorId} role="alert" className="m-0 text-xs text-accent-700">
            {error}
          </p>
        )}
        {window.location.protocol !== 'https:' && (
          <p className="m-0 text-xs text-neutral-700">
            This connection isn't encrypted: someone on this network could read the code and the device's token.
          </p>
        )}
        <Button variant="primary" type="submit" disabled={busy || code.trim() === '' || name.trim() === ''}>
          {busy && <Spinner />}
          Pair
        </Button>
      </form>
    </div>
  );
}
