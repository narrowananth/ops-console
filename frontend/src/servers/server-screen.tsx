import { type MutableRefObject, type ReactNode, useEffect, useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import type { TerminalLink } from '../components/ui/terminal-links';
import { type FindResults, type TerminalControl, XtermView } from '../components/ui/xterm-view';

/** How long a lost screen waits before each new try, in milliseconds; the last one repeats. */
const RETRY_MS = [500, 2_000, 5_000, 10_000];

/** Where a screen is: its socket opening, open with nothing printed yet, printing, or closed. */
type Link = 'opening' | 'quiet' | 'live' | 'lost';

/**
 * A Server terminal's screen, and what it says while it shows nothing: that it is connecting, or that the console lost
 * it. A lost one attaches again by itself and shows its output so far. `running` is false once the program ended.
 */
export function ServerScreen({
  id,
  running,
  waiting,
  interactive = false,
  hidden = false,
  onExit,
  onLost,
  reopen,
  onTitle,
  onFindResults,
  controlRef,
}: {
  id: string;
  running: boolean;
  /** What to say until the first output. */
  waiting: string;
  interactive?: boolean;
  hidden?: boolean;
  onExit?: () => void;
  onLost?: () => void;
  /** Opens another terminal in this one's place, for one that ends with its last viewer; its id comes in as `id`. */
  reopen?: () => Promise<void>;
  onTitle?: (title: string) => void;
  onFindResults?: (results: FindResults) => void;
  controlRef?: MutableRefObject<TerminalControl | null>;
}) {
  const [link, setLink] = useState<Link>('opening');
  /** Every attach is a new view, which reads the output again from the start. */
  const [view, setView] = useState(0);
  const [tries, setTries] = useState(0);
  const attach = () => {
    setLink('opening');
    if (reopen) reopen().catch(() => setLink('lost'));
    else setView((now) => now + 1);
  };
  const lost = link === 'lost' && running;
  // biome-ignore lint/correctness/useExhaustiveDependencies: one timer for each loss
  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(
      () => {
        setTries(tries + 1);
        attach();
      },
      RETRY_MS[Math.min(tries, RETRY_MS.length - 1)],
    );
    return () => clearTimeout(timer);
  }, [lost]);
  // After a loss the notice stays until a try gets through, and does not flicker with each one.
  const missing = running && (lost || (tries > 0 && link === 'opening'));
  return (
    <>
      <XtermView
        key={`${id} ${view}`}
        path={`/server-terminals/${id}`}
        interactive={interactive}
        hidden={hidden}
        onMessage={onExit}
        onSocket={(state) => {
          if (state === 'closed') {
            setLink('lost');
            onLost?.();
            return;
          }
          if (state === 'output') setTries(0);
          setLink(state === 'output' ? 'live' : 'quiet');
        }}
        onLink={openAddress}
        onTitle={onTitle}
        onFindResults={onFindResults}
        controlRef={controlRef}
        className="absolute inset-0 p-2.5"
      />
      {!hidden && missing && (
        <Notice>
          <span className="flex-1">The console lost this terminal. It tries again by itself.</span>
          <Button className="px-2.5 py-1 text-xs" onClick={attach}>
            Try now
          </Button>
        </Notice>
      )}
      {!hidden && running && !missing && (link === 'opening' || link === 'quiet') && (
        <Notice>
          <Spinner />
          {waiting}
        </Notice>
      )}
    </>
  );
}

/** Only addresses open from here: a path on the Server is no file of this machine. */
function openAddress(link: TerminalLink) {
  if (link.kind === 'url') window.open(link.url, '_blank', 'noopener,noreferrer');
}

const Notice = ({ children }: { children: ReactNode }) => (
  <div
    role="status"
    className="absolute inset-x-3 bottom-3 z-1 mx-auto flex max-w-md items-center gap-2.5 rounded-lg border border-line bg-popover px-3 py-2 text-xs text-text shadow-md"
  >
    {children}
  </div>
);
