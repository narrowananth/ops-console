import {
  ATTACHMENT_MAX_BYTES,
  type Attachment,
  attachmentSchema,
  fileToken,
  PASTED_TEXT_NAME,
  tokenName,
} from '@ops-console/shared';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { attachmentAddress, PaperClip } from '../components/ui/attachment-viewer';
import { apiBlob, apiUpload } from '../lib/api';
import { imageAddress } from '../lib/image-address';
import { latestStored, readStored, setStored, subscribeStored, useStored, writeStored } from '../lib/remember';
import { resizedForUpload } from '../lib/resize-image';
import { onSessionsForgotten, sessionOfKey } from '../lib/session-storage';
import { sessionDraftKey } from './links';

/** A file in the message being written: uploading, saved, or refused. Its name is unique in the message. */
export type FileItem = {
  name: string;
  /** The file picked, dropped or pasted on this page; null for one kept from before a reload. */
  file: File | null;
  /** A thumbnail for images. */
  preview: string | null;
  /** The first characters of a pasted text file, for its card; null until read. */
  snippet: string | null;
  saved: Attachment | null;
  error: string | null;
};

/** A file added on this page, with the upload that is its latest: an older one that answers late is not kept. */
type LiveItem = FileItem & { ticket: number };

const savedBody = z.object({ data: attachmentSchema });
const keptSchema = z.array(attachmentSchema);
/** How many characters of a pasted text a card shows. */
const SNIPPET_CHARS = 180;
const IMAGE = /\.(gif|jpe?g|png|webp)$/i;

/** Where a Session's composer keeps its saved files. */
const draftFilesKey = (sessionId: string) => `workspace.attachments.${sessionId}`;

/**
 * Files added on this page, by list, until removed or sent. They live outside the message box, so an upload that ends
 * while the operator is on another page or Session lands in the list all the same.
 */
const liveLists = new Map<string, LiveItem[]>();
const liveWatchers = new Set<() => void>();
const NONE: LiveItem[] = [];
let tickets = 0;

function setLive(list: string, change: (now: LiveItem[]) => LiveItem[]): void {
  liveLists.set(list, change(liveLists.get(list) ?? NONE));
  for (const watcher of liveWatchers) watcher();
}

/** Takes the items `leave` picks out of a live list, freeing their previews. */
function dropLive(list: string, leave: (item: LiveItem) => boolean): void {
  setLive(list, (now) =>
    now.filter((item) => {
      if (!leave(item)) return true;
      if (item.preview?.startsWith('blob:')) URL.revokeObjectURL(item.preview);
      return false;
    }),
  );
}

// A deleted Session's uploads stop: one that ends later is not kept.
onSessionsForgotten((gone) => {
  for (const list of [...liveLists.keys()]) {
    const id = sessionOfKey(list);
    if (id !== null && gone(id)) dropLive(list, () => true);
  }
});

// A saved file that left the stored list was sent, removed or replaced in another window.
subscribeStored((list) => {
  if (!liveLists.get(list)?.some((item) => item.saved)) return;
  const kept = new Set(latestStored(list, keptSchema, []).map((file) => file.path));
  const left = (item: LiveItem) => item.saved !== null && !kept.has(item.saved.path);
  if (liveLists.get(list)?.some(left)) dropLive(list, left);
});

const subscribeLive = (notify: () => void) => {
  liveWatchers.add(notify);
  return () => void liveWatchers.delete(notify);
};

/** `name`, or `name (2)` and on, so two files in one message never share a name. */
function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let n = 2;
  while (taken.has(`${stem} (${n})${ext}`)) n++;
  return `${stem} (${n})${ext}`;
}

/** Changes the file `name` of `list` while `ticket` is still its latest upload. */
const update = (list: string, name: string, ticket: number, change: Partial<FileItem>) =>
  setLive(list, (now) =>
    now.map((item) => (item.name === name && item.ticket === ticket ? { ...item, ...change } : item)),
  );

/** Starts the upload of `file` under `name`; the item in the live list follows it. */
function upload(sessionId: string, list: string, name: string, file: File, preview: string | null): number {
  const ticket = ++tickets;
  setLive(list, (now) => [
    ...now.filter((item) => item.name !== name),
    { name, file, preview, snippet: null, saved: null, error: null, ticket },
  ]);
  // The daemon refuses an empty or too large file too; saying so here spares the trip.
  if (file.size === 0) {
    update(list, name, ticket, { error: `${name} is empty: nothing to attach` });
    return ticket;
  }
  if (file.size > ATTACHMENT_MAX_BYTES) {
    update(list, name, ticket, {
      error: `${name} is larger than ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)} MB: attach a smaller file`,
    });
    return ticket;
  }
  // Settings › Chat › Resize image attachments: an image over 2000px on its long edge goes scaled down.
  resizedForUpload(file)
    .then((sent) => {
      if (sent !== file) update(list, name, ticket, { file: sent });
      return apiUpload(`/sessions/${sessionId}/attachments?name=${encodeURIComponent(name)}`, sent, savedBody);
    })
    .then(
      (body) => {
        // Removed, sent or replaced while it uploaded: the file is not the message's any more.
        if (!(liveLists.get(list) ?? NONE).some((item) => item.name === name && item.ticket === ticket)) return;
        const saved = { ...body.data, name };
        update(list, name, ticket, { saved });
        setStored(list, keptSchema, [], (now) => [...now.filter((item) => item.name !== name), saved]);
      },
      (failure: unknown) =>
        update(list, name, ticket, { error: failure instanceof Error ? failure.message : String(failure) }),
    );
  return ticket;
}

/** Uploads the files into `list` and gives back the name each goes under in the message. */
function addFiles(sessionId: string, list: string, files: File[]): string[] {
  // Read now, not from a render: a paste that fetched its files first adds after other files came.
  const taken = new Set([
    ...(liveLists.get(list) ?? NONE).map((item) => item.name),
    ...readStored(list, keptSchema, []).map((item) => item.name),
  ]);
  return files.map((file) => {
    const name = uniqueName(tokenName(file.name || 'pasted'), taken);
    taken.add(name);
    const ticket = upload(sessionId, list, name, file, null);
    if (file.type.startsWith('image/'))
      void imageAddress(file).then((preview) => update(list, name, ticket, { preview }));
    // A video shows its first frame once the browser has read it; one it cannot decode keeps its icon.
    if (file.type.startsWith('video/'))
      void videoPoster(file).then((poster) => poster && update(list, name, ticket, { preview: poster }));
    return name;
  });
}

/**
 * Attaches files to a Session's Draft from outside its composer, as a drop on its row in the Sessions list does: each
 * uploads, and each but pasted text goes at the end of the Draft's words as a chip.
 */
export function attachToDraft(sessionId: string, files: File[]): void {
  const names = addFiles(sessionId, draftFilesKey(sessionId), files).filter((name) => !PASTED_TEXT_NAME.test(name));
  if (names.length === 0) return;
  const chips = names.map((name) => fileToken(name)).join(' ');
  setStored(sessionDraftKey(sessionId), z.string(), '', (now) =>
    now.trim() === '' ? `${chips} ` : `${now.trimEnd()} ${chips} `,
  );
}

/**
 * The files attached to a message being written, kept under `list` in this browser. Each uploads as soon as it is
 * added: picked, dropped or pasted. A file stays through a reload or a switch until removed or sent.
 */
export function useAttachments(sessionId: string, list = draftFilesKey(sessionId)) {
  const [kept, setKept] = useStored(list, keptSchema, []);
  const live = useSyncExternalStore(subscribeLive, () => liveLists.get(list) ?? NONE);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [snippets, setSnippets] = useState<Record<string, string>>({});
  const urls = useRef(new Set<string>());
  useEffect(() => {
    const made = urls.current;
    return () => {
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, []);

  const items: FileItem[] = [
    ...kept
      .filter((saved) => !live.some((item) => item.name === saved.name))
      .map((saved) => ({
        name: saved.name,
        file: null,
        preview: thumbs[saved.name] || null,
        snippet: null,
        saved,
        error: null,
      })),
    ...live.map(({ ticket: _ticket, ...item }) => item),
  ].map((item) => ({ ...item, snippet: snippets[item.name] ?? null }));

  // Thumbnails for images kept from before a reload, read back from the daemon.
  const missing = kept.filter(
    (saved) => IMAGE.test(saved.name) && !(saved.name in thumbs) && !live.some((item) => item.name === saved.name),
  );
  const missingKey = missing.map((saved) => saved.path).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key lists the files to read
  useEffect(() => {
    for (const saved of missing) {
      setThumbs((now) => ({ ...now, [saved.name]: '' }));
      apiBlob(attachmentAddress(saved.path)).then(
        (blob) => {
          const url = URL.createObjectURL(blob);
          urls.current.add(url);
          setThumbs((now) => ({ ...now, [saved.name]: url }));
        },
        () => {},
      );
    }
  }, [missingKey]);

  // The first lines of each pasted text file, for its card: read from the file on this page, or back from the daemon.
  const unread = items.filter((item) => PASTED_TEXT_NAME.test(item.name) && !(item.name in snippets));
  const unreadKey = unread.map((item) => item.name).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key lists the files to read
  useEffect(() => {
    for (const item of unread) {
      setSnippets((now) => ({ ...now, [item.name]: '' }));
      const source = item.file
        ? Promise.resolve<Blob>(item.file)
        : item.saved
          ? apiBlob(attachmentAddress(item.saved.path))
          : null;
      source
        ?.then((blob) => blob.slice(0, SNIPPET_CHARS * 2).text())
        .then(
          (text) =>
            setSnippets((now) => ({ ...now, [item.name]: text.replace(/\s+/g, ' ').trim().slice(0, SNIPPET_CHARS) })),
          () => {},
        );
    }
  }, [unreadKey]);

  const add = (files: File[]): string[] => addFiles(sessionId, list, files);

  /** Puts `text` in the pasted text file `name`: the same name in the message, the new text uploaded. */
  const rewrite = (name: string, text: string) => {
    setSnippets((now) => Object.fromEntries(Object.entries(now).filter(([key]) => key !== name)));
    upload(sessionId, list, name, new File([text], name, { type: 'text/plain' }), null);
  };

  /** Puts `file` in place of the attached file `name`, as Save on an annotated image does; it uploads again. */
  const replace = (name: string, file: File) => {
    const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
    if (preview) urls.current.add(preview);
    upload(sessionId, list, name, file, preview);
  };

  /** Puts files the daemon already holds back among the message's files, as a message taken back had them. */
  const restore = (files: Attachment[]) => {
    const names = files.map((file) => file.name);
    dropLive(list, (item) => names.includes(item.name));
    setKept((now) => [...now.filter((item) => !names.includes(item.name)), ...files]);
  };

  const remove = (names: string[]) => {
    dropLive(list, (item) => names.includes(item.name));
    setSnippets((now) => Object.fromEntries(Object.entries(now).filter(([name]) => !names.includes(name))));
    setKept((now) => now.filter((item) => !names.includes(item.name)));
  };

  return {
    items,
    find: (name: string) => items.find((item) => item.name === name),
    /** The saved files among `names`, in that order. */
    saved: (names: string[]) =>
      names.flatMap((name) => {
        const item = items.find((candidate) => candidate.name === name);
        return item?.saved ? [item.saved] : [];
      }),
    uploading: (names: string[]) =>
      items.some((item) => names.includes(item.name) && item.saved === null && item.error === null),
    add,
    rewrite,
    replace,
    restore,
    remove,
  };
}

/** The saved files of a list, read now rather than from a render. */
export const readAttachments = (list: string): Attachment[] => readStored(list, keptSchema, []);

/** Drops a list's files, as Cancel on an edit does; the files the daemon saved stay in the Session's folder. */
export function clearAttachments(list: string): void {
  dropLive(list, () => true);
  writeStored(list, [], []);
}

/** Puts saved files in a list, replacing what it held. */
export function keepAttachments(list: string, files: Attachment[]): void {
  dropLive(list, () => true);
  writeStored(list, files, []);
}

/** The first frame of a video as a small picture, or null when the browser cannot read it. */
function videoPoster(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    const done = (poster: string | null) => {
      URL.revokeObjectURL(url);
      resolve(poster);
    };
    video.muted = true;
    video.preload = 'metadata';
    video.onerror = () => done(null);
    video.onloadeddata = () => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 96 / (video.videoWidth || 96));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
      done(canvas.toDataURL('image/jpeg', 0.7));
    };
    video.src = url;
  });
}

/** Files in a drag or a paste; empty when it carries only text. */
export const filesIn = (data: DataTransfer | null) => Array.from(data?.files ?? []);

/** Opens the file picker; the picked files go to `onFiles`. */
export function AttachButton({ onFiles, disabled }: { onFiles: (files: File[]) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        aria-label="Attach files"
        title="Attach files: images, logs, PDFs. They go in the text where the cursor is. You can also drop or paste them."
        disabled={disabled}
        // Keeps the cursor where it is in the message, so the file goes there.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => input.current?.click()}
        className="flex size-9 flex-none cursor-pointer items-center justify-center rounded-full border border-line bg-card text-neutral-700 hover:border-accent-300 hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
      >
        <PaperClip size={18} />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          onFiles(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />
    </>
  );
}
