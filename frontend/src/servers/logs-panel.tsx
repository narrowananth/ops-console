import { useRef, useState } from 'react';
import { TerminalFindBar } from '../browser/terminal-find-bar';
import { IconButton } from '../components/ui/icon-button';
import { ClearIcon, CloseIcon, FindIcon, LogsIcon } from '../components/ui/icons';
import type { FindResults, TerminalControl } from '../components/ui/xterm-view';
import { type LogTarget, useServerLogs } from '../lib/server-queries';
import { Failure } from './server-parts';
import { ServerScreen } from './server-screen';

const NO_RESULTS: FindResults = { index: 0, count: 0 };

/** A workload's last lines and what comes after, for as long as it is on show. */
export function LogsPanel({ serverId, target, onClose }: { serverId: string; target: LogTarget; onClose: () => void }) {
  const { terminal, failure, reopen } = useServerLogs(serverId, target);
  const [ended, setEnded] = useState(false);
  const [finding, setFinding] = useState(false);
  const [results, setResults] = useState(NO_RESULTS);
  const control = useRef<TerminalControl | null>(null);
  const endFind = () => {
    setFinding(false);
    setResults(NO_RESULTS);
    control.current?.endFind();
  };
  return (
    <section
      aria-label={`Logs of ${target.name}`}
      className="flex h-[45%] min-h-56 flex-none flex-col border-t border-line bg-bg"
    >
      <div className="flex flex-none items-center gap-0.5 border-b border-line bg-surface px-3 py-1">
        <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
          <span aria-hidden className="flex flex-none text-neutral-700">
            <LogsIcon />
          </span>
          <h3 className="m-0 min-w-0 truncate font-mono text-xs font-normal">{target.name}</h3>
          <span role="status" className="flex-none text-neutral-700">
            {ended ? 'The log ended' : ''}
          </span>
        </span>
        <IconButton
          label="Find"
          title="Find in the log"
          pressed={finding}
          disabled={terminal === null}
          onClick={() => (finding ? endFind() : setFinding(true))}
        >
          <FindIcon />
        </IconButton>
        <IconButton
          label="Clear"
          title="Clear what is on show. The log itself stays as it is."
          disabled={terminal === null}
          onClick={() => control.current?.clear()}
        >
          <ClearIcon />
        </IconButton>
        <IconButton label="Close logs" onClick={onClose}>
          <CloseIcon />
        </IconButton>
      </div>
      {finding && (
        <TerminalFindBar
          focusRequest={1}
          results={results}
          onFind={(query, options) => control.current?.find(query, options)}
          onClose={endFind}
        />
      )}
      <div className="relative min-h-0 flex-1">
        {failure !== null ? (
          <div className="px-4 py-3">
            <Failure>{failure}</Failure>
          </div>
        ) : (
          terminal !== null && (
            <ServerScreen
              id={terminal}
              running={!ended}
              waiting="Waiting for the first line…"
              reopen={reopen}
              onExit={() => setEnded(true)}
              onFindResults={setResults}
              controlRef={control}
            />
          )
        )}
      </div>
    </section>
  );
}
