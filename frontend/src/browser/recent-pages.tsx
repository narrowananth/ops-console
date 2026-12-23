import { forgetVisit, useFavicons, useHistory } from './history';

const SHOWN = 6;

/** A blank tab's Recent list under the Local servers (t3code's recent URL cards): a click opens the page in the tab. */
export function RecentPages({ onOpen }: { onOpen: (address: string) => void }) {
  const recent = useHistory().slice(0, SHOWN);
  const favicon = useFavicons();
  if (recent.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 px-6 pb-5">
      <h4 className="m-0 text-xs font-semibold tracking-[0.06em] text-neutral-600 uppercase">Recent</h4>
      <ul aria-label="Recent pages" className="m-0 flex list-none flex-col gap-1 p-0">
        {recent.map((entry) => {
          const icon = favicon(entry.url);
          return (
            <li key={entry.url} className="group flex items-center gap-1 rounded-lg hover:bg-neutral-200">
              <button
                type="button"
                title={entry.url}
                onClick={() => onOpen(entry.url)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 py-1.5 text-left text-[13px] text-text"
              >
                {icon ? (
                  <img src={icon} alt="" width={14} height={14} referrerPolicy="no-referrer" className="size-3.5" />
                ) : (
                  <span aria-hidden className="size-3.5 flex-none rounded-sm bg-neutral-300" />
                )}
                <span className="min-w-0 truncate">{entry.title || entry.url}</span>
                <span className="ml-auto min-w-0 flex-none truncate font-mono text-[11px] text-neutral-600">
                  {entry.url.replace(/^https?:\/\//, '')}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Remove ${entry.title || entry.url} from the history`}
                title="Remove from the history"
                onClick={() => forgetVisit(entry.url)}
                className="mr-1.5 flex size-5 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-neutral-600 opacity-0 group-hover:opacity-100 hover:bg-neutral-300 hover:text-text focus:opacity-100"
              >
                ×
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
