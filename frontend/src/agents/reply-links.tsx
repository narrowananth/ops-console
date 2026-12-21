import { type FileRef, parseFileRef, pathInFolder } from '@ops-console/shared';
import { createContext, type ReactNode, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { useBrowserPanel } from '../browser/browser-links';
import { isWebUrl } from '../browser/loopback';
import { type ContextMenuEntry, contextMenuHandlers } from '../components/ui/context-menu';
import { copyText } from '../lib/clipboard';
import { type FileOpener, type FileTarget, fileMenuEntries } from '../lib/editors';
import { useRepoSessions } from '../lib/queries';
import { sessionPath } from '../workspace/links';
import { showNotice } from '../workspace/session-lifecycle';

/**
 * How a file named in a Session's conversation opens: the Session's folder the path resolves in, its opener, and the
 * right panel's File tab. A Session view provides it; elsewhere a path stays text.
 */
export type ReplyFiles = { folder: string | null; opener: FileOpener; preview: ((target: FileTarget) => void) | null };

const ReplyFilesContext = createContext<ReplyFiles | null>(null);

export const ReplyFilesProvider = ReplyFilesContext.Provider;

/** The file `ref` names inside the Session's folder, as a target to open; null for a path outside it. */
export function targetOf(ref: FileRef, folder: string | null): FileTarget | null {
  const path = pathInFolder(ref.path, folder);
  if (path === null) return null;
  return { path, ...(ref.line ? { line: ref.line } : {}), ...(ref.column ? { column: ref.column } : {}) };
}

/**
 * A path in a reply (`src/a.ts:12`, a Markdown link to a file): a click opens it in the editor at its line, Cmd or Ctrl
 * held shows it in the right panel, and a right click offers the rest. Outside a Session, or for a path that leaves the
 * Session's folder, the text shows as written.
 */
export function FileLink({ refText, children }: { refText: string; children: ReactNode }) {
  const files = useContext(ReplyFilesContext);
  const ref = parseFileRef(refText);
  const target = files && ref ? targetOf(ref, files.folder) : null;
  if (files === null || target === null) return <>{children}</>;
  const { opener, preview, folder } = files;
  const fail = (message: string) => showNotice(message, null, true);
  const absolute = folder ? `${folder.replace(/\/+$/, '')}/${target.path}` : null;
  const menu = contextMenuHandlers(`File ${target.path}`, () =>
    fileMenuEntries(opener, target, { absolute, preview: preview ? () => preview(target) : undefined, onError: fail }),
  );
  const where = target.line ? `${target.path}:${target.line}` : target.path;
  return (
    <a
      href={`#${encodeURIComponent(where)}`}
      data-file-ref={refText}
      title={`Open ${where} in ${opener.current ? 'the editor' : 'an editor'}${preview ? '. Cmd or Ctrl-click shows it in the panel' : ''}. Right-click for more.`}
      className="cursor-pointer text-info underline decoration-dotted underline-offset-2 break-all"
      onClick={(event) => {
        event.preventDefault();
        if (preview && (event.metaKey || event.ctrlKey)) preview(target);
        else opener.openIn(target, undefined, fail);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {children}
    </a>
  );
}

/** Whether `text` in inline code should draw as a file link: a Session around it, and a path inside its folder. */
export function useIsFileRef(text: string): boolean {
  const files = useContext(ReplyFilesContext);
  if (files === null) return false;
  const ref = parseFileRef(text);
  return ref !== null && targetOf(ref, files.folder) !== null;
}

/** The right-click rows of a web link: where it opens, and copying it. */
export function linkMenuEntries(href: string, text: string, panel: { open: (url: string) => void } | null) {
  const entries: ContextMenuEntry[] = [
    ...(panel && isWebUrl(href) ? [{ label: 'Open in Browser panel', onSelect: () => panel.open(href) }] : []),
    { label: 'Open in new tab', onSelect: () => void window.open(href, '_blank', 'noopener,noreferrer') },
    { separator: true },
    { label: 'Copy link', onSelect: () => void copyText(href) },
    ...(text.trim() && text.trim() !== href
      ? [{ label: 'Copy link text', onSelect: () => void copyText(text.trim()) }]
      : []),
  ];
  return entries;
}

/** The handlers that give a web link its right-click menu. */
export function useLinkMenu(href: string, text: () => string) {
  const panel = useBrowserPanel();
  return contextMenuHandlers(`Link ${href}`, () => linkMenuEntries(href, text(), panel));
}

/** The Session a link points at: `session:<id>`, or this console's own Sessions page address. */
export function sessionIdOfHref(href: string): string | null {
  if (href.startsWith('session:')) return href.slice('session:'.length) || null;
  try {
    const url = new URL(href, window.location.origin);
    if (url.origin !== window.location.origin || url.pathname !== '/sessions') return null;
    return url.searchParams.get('session');
  } catch {
    return null;
  }
}

/** A link to a Session in a reply, drawn as a chip with its title (t3code's thread link); a click opens the Session. */
export function SessionLinkChip({ sessionId, children }: { sessionId: string; children: ReactNode }) {
  const navigate = useNavigate();
  const sessions = useRepoSessions();
  const session = sessions.data?.find((one) => one.id === sessionId);
  const href = sessionPath(sessionId);
  const menu = contextMenuHandlers('Session link', () => [
    { label: 'Open Session', onSelect: () => navigate(href) },
    { label: 'Copy link', onSelect: () => void copyText(`${window.location.origin}${href}`) },
  ]);
  return (
    <a
      href={href}
      data-session-link={sessionId}
      title={session ? `Open the Session “${session.title}”` : 'Open this Session'}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        navigate(href);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
      className="inline-flex max-w-full items-center gap-1 rounded-full bg-neutral-200 px-2 py-px align-baseline text-xs font-medium text-text no-underline hover:bg-neutral-300"
    >
      <span aria-hidden className="size-1.5 flex-none rounded-full bg-accent" />
      <span className="min-w-0 truncate">{session?.title ?? children}</span>
    </a>
  );
}
