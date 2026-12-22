import {
  type DiffSource,
  EDITORS,
  type EditorId,
  editorById,
  editorIdSchema,
  editorsSchema,
  FolderTarget,
  LinkKind,
  REMOTE_OPEN_EDITORS,
  type RemoteOpenTarget,
  remoteEditorUrl,
  remoteOpenTargets,
  type SaveSessionFileBody,
  type SessionFile,
  sessionFileSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { BrandIcon } from '../components/ui/brand-icon';
import type { ContextMenuEntry } from '../components/ui/context-menu';
import { VsCodeIcon } from '../components/ui/icons';
import { apiGet, apiSend } from './api';
import { copyText } from './clipboard';
import { useLinkedEnvironments } from './environment-queries';
import { activeEnvironment } from './environment-target';
import { readStored, useStored } from './remember';
import { machineName, remoteOrigin } from './session';

/** The editor files open in, picked in the Open in menu or Settings › Diffs; null opens the first one found. */
export const PREFERRED_EDITOR = { key: 'editor.preferred', schema: editorIdSchema.nullable(), fallback: null };

/** The SSH host a Paired device's editor reaches this machine by; empty uses the name the page reached it by. */
export const REMOTE_EDITOR_HOST = { key: 'editor.remote-host', schema: z.string(), fallback: '' };

export function usePreferredEditor() {
  return useStored(PREFERRED_EDITOR.key, PREFERRED_EDITOR.schema, PREFERRED_EDITOR.fallback);
}

export function useRemoteEditorHost() {
  return useStored(REMOTE_EDITOR_HOST.key, REMOTE_EDITOR_HOST.schema, REMOTE_EDITOR_HOST.fallback);
}

/** Where the tab's Linked environment runs when it is an SSH host or a WSL distribution; null otherwise. */
export type LinkedFolderHost = Parameters<typeof remoteOpenTargets>[0];

/**
 * The SSH host or WSL distribution the tab's Linked environment runs on, which an editor here reaches its folders
 * through; null on this console and on a Console link.
 */
export function useLinkedFolderHost(): LinkedFolderHost | null {
  const id = activeEnvironment();
  const links = useLinkedEnvironments();
  const target = id === null ? undefined : links.data?.find((link) => link.id === id)?.target;
  if (target?.kind === LinkKind.Ssh) return { kind: 'ssh', host: target.host, user: target.user };
  if (target?.kind === LinkKind.Wsl) return { kind: 'wsl', distro: target.distro };
  return null;
}

/** Links that open `folder` of the tab's SSH or WSL environment in an editor here; empty elsewhere. */
export function useRemoteOpenTargets(folder: string | null): RemoteOpenTarget[] {
  const host = useLinkedFolderHost();
  return host && folder ? remoteOpenTargets(host, folder) : [];
}

const LINKED_EDITORS: { id: EditorId; label: string }[] = REMOTE_OPEN_EDITORS.map(({ editor, label }) => ({
  id: editor,
  label,
}));

/**
 * The editors on the console's machine. A page on a Paired device lists the ones that open over SSH instead, and a tab
 * on an SSH or WSL environment the ones that open its folders through Remote-SSH or Remote-WSL.
 */
export function useEditors() {
  const remote = remoteOrigin();
  const linked = useLinkedFolderHost();
  const found = useQuery({
    queryKey: ['editors'],
    queryFn: () => apiGet('/editors', z.object({ data: editorsSchema })).then((body) => body.data),
    staleTime: 5 * 60_000,
    enabled: !remote && linked === null,
  });
  const editors: { id: EditorId; label: string }[] = remote
    ? EDITORS.filter((editor) => 'remote' in editor).map(({ id, label }) => ({ id, label }))
    : linked
      ? LINKED_EDITORS
      : (found.data?.editors ?? []);
  return {
    editors,
    fileManager: remote || linked ? null : (found.data?.file_manager ?? 'file manager'),
    isPending: !remote && linked === null && found.isPending,
    error: found.isError ? found.error.message : null,
    remote,
    linked,
  };
}

/** The editor an open goes to: the picked one when it is on the list, else the first. */
export function editorFor(list: { id: EditorId }[], preferred: EditorId | null): EditorId | null {
  if (preferred && list.some((one) => one.id === preferred)) return preferred;
  return list[0]?.id ?? null;
}

/** A file to open: relative to its folder, which is the Session's own or an Opened Repo's. */
export type FileTarget = { path: string; repoId?: string | null; line?: number; column?: number };

/**
 * Opens files and folders of one Session. On the console's machine the daemon starts the editor; on a Paired device
 * the page follows the editor's SSH address, as no editor there can reach the console's disk otherwise. `folder` is the
 * Session's folder on the console's machine, which the SSH address needs.
 */
export function useFileOpener(sessionId: string, folder: string | null, repoFolders: Record<string, string> = {}) {
  const { editors, fileManager, remote, linked } = useEditors();
  const [preferred, setPreferred] = usePreferredEditor();
  const open = useMutation({
    mutationFn: async ({
      target,
      editor,
      reveal = false,
    }: {
      target: FileTarget | null;
      editor?: EditorId;
      reveal?: boolean;
    }) => {
      const chosen = editor ?? editorFor(editors, readStored(PREFERRED_EDITOR.key, PREFERRED_EDITOR.schema, null));
      if (linked) {
        const root = target?.repoId ? (repoFolders[target.repoId] ?? null) : folder;
        if (root === null) throw new Error('This Session has no folder yet');
        const absolute = target ? `${root.replace(/\/+$/, '')}/${target.path}` : root;
        const link = remoteOpenTargets(linked, absolute).find((one) => one.editor === (chosen ?? 'vscode'));
        if (!link) throw new Error('That editor cannot open files on another machine');
        const at = target?.line ? `:${target.line}${target.column ? `:${target.column}` : ''}` : '';
        window.location.assign(`${link.url}${at}`);
        return;
      }
      if (remote) {
        const root = target?.repoId ? (repoFolders[target.repoId] ?? null) : folder;
        if (root === null) throw new Error('This Session has no folder yet');
        const absolute = target ? `${root.replace(/\/+$/, '')}/${target.path}` : root;
        const host = readStored(REMOTE_EDITOR_HOST.key, REMOTE_EDITOR_HOST.schema, '') || machineName();
        const url = remoteEditorUrl(chosen ?? 'vscode', host, absolute, target ?? {});
        if (url === null) throw new Error('That editor cannot open files on another machine');
        window.location.assign(url);
        return;
      }
      await apiSend(
        'POST',
        `/sessions/${sessionId}/open-folder`,
        {
          target: reveal ? FolderTarget.Folder : FolderTarget.Editor,
          ...(target ? { path: target.path } : {}),
          ...(target?.repoId ? { repo_id: target.repoId } : {}),
          ...(!reveal && chosen ? { editor: chosen } : {}),
          ...(!reveal && target?.line ? { line: target.line } : {}),
          ...(!reveal && target?.line && target.column ? { column: target.column } : {}),
        },
        z.undefined(),
      );
    },
  });
  const current = editorFor(editors, preferred);
  return {
    editors,
    current,
    remote,
    fileManager,
    setPreferred,
    pending: open.isPending,
    error: open.isError ? open.error.message : null,
    /** Opens `target` (the folder itself when null) in `editor`, or the picked one; with `editor` given it becomes the pick. */
    openIn: (target: FileTarget | null, editor?: EditorId, onError?: (message: string) => void) => {
      if (editor) setPreferred(editor);
      open.mutate({ target, editor }, { onError: (failure) => onError?.(failure.message) });
    },
    reveal: (target: FileTarget | null, onError?: (message: string) => void) =>
      open.mutate({ target, reveal: true }, { onError: (failure) => onError?.(failure.message) }),
  };
}

export type FileOpener = ReturnType<typeof useFileOpener>;

/**
 * The right-click rows for a file (t3code's file menu): open in the picked editor, open with any other found, reveal in
 * the file manager, show it in the right panel, and copy its path.
 */
export function fileMenuEntries(
  opener: FileOpener,
  target: FileTarget,
  options: { absolute: string | null; preview?: () => void; onError?: (message: string) => void },
): ContextMenuEntry[] {
  const where = target.line ? `${target.path}:${target.line}` : target.path;
  const current = opener.current;
  const others = opener.editors.filter((editor) => editor.id !== current);
  return [
    ...(current
      ? [
          {
            label: `Open in ${editorById(current)?.label ?? current}`,
            icon: <EditorMark id={current} />,
            onSelect: () => opener.openIn(target, undefined, options.onError),
          },
        ]
      : [{ label: 'Open in editor', onSelect: () => opener.openIn(target, undefined, options.onError) }]),
    ...(options.preview ? [{ label: 'Show in panel', onSelect: options.preview }] : []),
    ...(others.length > 0
      ? [
          { heading: 'Open with' },
          ...others.map((editor) => ({
            label: editor.label,
            icon: <EditorMark id={editor.id} />,
            onSelect: () => opener.openIn(target, editor.id, options.onError),
          })),
        ]
      : []),
    { separator: true as const },
    ...(opener.fileManager
      ? [{ label: `Reveal in ${opener.fileManager}`, onSelect: () => opener.reveal(target, options.onError) }]
      : []),
    { label: 'Copy path', onSelect: () => void copyText(options.absolute ?? target.path) },
    { label: 'Copy relative path', onSelect: () => void copyText(target.path) },
    ...(target.line ? [{ label: `Copy ${where}`, onSelect: () => void copyText(where) }] : []),
  ];
}

/** An editor's mark: its brand where the console draws one, else its initials. */
export function EditorMark({ id }: { id: EditorId }) {
  if (id === 'vscode' || id === 'vscode-insiders' || id === 'vscodium') return <VsCodeIcon />;
  if (id === 'cursor') return <BrandIcon brand="cursor" size="xxs" />;
  const label = editorById(id)?.label ?? id;
  const initials = label
    .split(/\s+/)
    .map((word) => word[0])
    .join('')
    .slice(0, 2);
  return (
    <span
      aria-hidden
      className="inline-flex size-4 flex-none items-center justify-center rounded-[3px] bg-neutral-200 font-mono text-[9px] font-semibold text-neutral-800"
    >
      {initials}
    </span>
  );
}

/** One file of the Session's folder at a diff source's version, for the File tab and the Diff panel's hidden lines. */
export function useSessionFile(
  sessionId: string,
  query: { path: string; repoId?: string | null; source?: DiffSource; commit?: string | null; turn?: number | null },
  enabled = true,
) {
  const params = new URLSearchParams({ path: query.path });
  if (query.repoId) params.set('repo_id', query.repoId);
  if (query.source) params.set('source', query.source);
  if (query.commit) params.set('commit', query.commit);
  if (query.turn) params.set('turn', String(query.turn));
  return useQuery<SessionFile>({
    queryKey: ['session-file', sessionId, params.toString()],
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/file?${params}`, z.object({ data: sessionFileSchema })).then((body) => body.data),
    enabled,
    staleTime: 10_000,
  });
}

/** Saves the operator's edit of a file of the Session's folder; the File tab and the Diff panel read it again. */
export function useSaveSessionFile(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveSessionFileBody) =>
      apiSend('PUT', `/sessions/${sessionId}/file`, body, z.object({ data: sessionFileSchema })).then(
        (answer) => answer.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['session-file', sessionId] });
      void client.invalidateQueries({ queryKey: ['session-diff', sessionId] });
    },
  });
}
