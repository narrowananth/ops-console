import { CheckCircleIcon, WarningIcon } from '../components/ui/icons';
import type { Concern } from './attention';
import { AskIcon, Block, CARD } from './server-parts';
import type { OpenTab, ServerTab } from './server-tabs';

const CONCERN_TONE = { bad: 'text-accent-700', warn: 'text-warn', info: 'text-info' };

/** What needs a look, each with a way to it and to the agent. */
export function Attention({
  concerns,
  current,
  fine,
  onTab,
}: {
  concerns: Concern[];
  /** The tab it is on, which it does not lead to. */
  current: ServerTab;
  /** What it says when there is nothing. */
  fine?: string;
  onTab: OpenTab;
}) {
  return (
    <Block title="Needs attention" sub={concerns.length > 0 ? String(concerns.length) : undefined}>
      <div className={`overflow-hidden ${CARD}`}>
        {concerns.length === 0 ? (
          <p className="m-0 flex items-center gap-2.5 px-4 py-3 text-[13px] text-neutral-700">
            <CheckCircleIcon tone="text-ok" />
            {fine}
          </p>
        ) : (
          <ul className="m-0 list-none divide-y divide-line p-0">
            {concerns.map(({ id, tone, title, text, tab, prompt }) => (
              <li key={id} className="flex items-center gap-3 py-2 pr-3 pl-4">
                <span aria-hidden className={`flex flex-none ${CONCERN_TONE[tone]}`}>
                  <WarningIcon />
                </span>
                <div className="min-w-0 flex-1 text-[13px]">
                  <span className="font-semibold">{title}</span>{' '}
                  <span className="text-xs text-neutral-700">{text}</span>
                </div>
                {tab && tab !== current && (
                  <button
                    type="button"
                    onClick={() => onTab(tab)}
                    className="cursor-pointer border-0 bg-transparent px-1.5 py-1 text-xs font-semibold text-accent-700 hover:underline"
                  >
                    Show
                  </button>
                )}
                <AskIcon prompt={prompt} about={title} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Block>
  );
}
