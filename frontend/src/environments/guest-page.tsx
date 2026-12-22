import {
  errorBodySchema,
  GUEST_ATTACHMENT_MAX_BYTES,
  GUEST_ATTACHMENTS_MAX,
  GUEST_IMAGE_TYPES,
  type GuestView,
  guestViewSchema,
} from '@ops-console/shared';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { Button, Spinner } from '../components/ui/button';
import { Markdown } from '../components/ui/markdown';

/** Where this tab keeps the Guest token once it has left the address bar. */
const TOKEN_KEY = 'ops-console.guest-token';
const NAME_KEY = 'ops-console.guest-name';
/** How often the Session is read again while the page is open. */
const POLL_MS = 3000;

const FIELD =
  'w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400';

/**
 * The Guest token from the link's fragment, which never reaches a server; kept for this tab only, and taken off the
 * address so a copied address does not carry it.
 */
export function takeGuestToken(): string | null {
  const fromLink = new URLSearchParams(window.location.hash.slice(1)).get('guest');
  if (fromLink) {
    sessionStorage.setItem(TOKEN_KEY, fromLink);
    window.history.replaceState(null, '', window.location.pathname);
    return fromLink;
  }
  return sessionStorage.getItem(TOKEN_KEY);
}

class GuestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function guestCall<T extends z.ZodType>(
  token: string,
  method: 'GET' | 'POST',
  path: string,
  schema: T,
  body?: unknown,
): Promise<z.infer<T>> {
  let response: Response;
  try {
    response = await fetch(`/api/guest${path}`, {
      method,
      headers: {
        Authorization: `Guest ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new GuestError('The console does not answer. It may be off, or off this network.', 0);
  }
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = errorBodySchema.safeParse(json);
    throw new GuestError(
      parsed.success ? parsed.data.error.message : `The console answered ${response.status}`,
      response.status,
    );
  }
  return schema.parse(json);
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * The page a Guest link opens, on the Remote port and without pairing: the one Session it shares, read again every few
 * seconds, and a form to propose a message the operator sends or dismisses. It reaches nothing else.
 */
export function GuestPage() {
  const [token] = useState(takeGuestToken);
  const [view, setView] = useState<GuestView | null>(null);
  const [error, setError] = useState<GuestError | null>(null);
  const read = useCallback(async () => {
    if (token === null) return;
    try {
      setView(await guestCall(token, 'GET', '', z.object({ data: guestViewSchema })).then((body) => body.data));
      setError(null);
    } catch (caught) {
      setError(caught instanceof GuestError ? caught : new GuestError(String(caught), 0));
    }
  }, [token]);
  const ended = error !== null && (error.status === 401 || error.status === 403);
  useEffect(() => {
    if (ended) return;
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(timer);
  }, [read, ended]);

  if (token === null || ended) {
    return (
      <Notice>
        {error?.message ?? 'This page opens from a Guest link. Ask the person who shared it for the link again.'}
      </Notice>
    );
  }
  if (view === null) {
    return <Notice>{error ? error.message : 'Opening the shared Session…'}</Notice>;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-none items-center gap-3 border-b border-line px-6 py-3">
        <h1 className="m-0 min-w-0 flex-1 truncate text-sm font-semibold">{view.title}</h1>
        {view.working && (
          <span className="flex items-center gap-1.5 text-xs text-neutral-700">
            <Spinner />
            Working
          </span>
        )}
        <span className="text-xs text-neutral-700">Shared until {new Date(view.expires_at).toLocaleString()}</span>
      </header>
      {error && (
        <div role="alert" className="border-b border-line bg-accent-100 px-6 py-1.5 text-xs text-accent-700">
          {error.message}
        </div>
      )}
      <Conversation view={view} />
      <ProposeForm token={token} />
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div role="status" className="max-w-md rounded-lg border border-line bg-card px-6 py-5 text-[15px] shadow-sm">
        {children}
      </div>
    </div>
  );
}

function Conversation({ view }: { view: GuestView }) {
  const end = useRef<HTMLDivElement>(null);
  const count = view.messages.length;
  useEffect(() => {
    if (count > 0) end.current?.scrollIntoView({ block: 'end' });
  }, [count]);
  return (
    <section aria-label="Conversation" className="min-h-0 flex-1 overflow-auto px-6 py-4">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {view.messages.length === 0 && <p className="m-0 text-sm text-neutral-700">Nothing has been said yet.</p>}
        {view.messages.map((message) =>
          message.role === 'operator' ? (
            <div
              key={message.id}
              className="self-end rounded-xl bg-neutral-200 px-4 py-2.5 text-[13px] whitespace-pre-wrap"
            >
              {message.text}
            </div>
          ) : (
            <Markdown key={message.id} source={message.text} />
          ),
        )}
        <div ref={end} />
      </div>
    </section>
  );
}

/** A message for the operator to send: the guest's name, the text and up to three images. */
function ProposeForm({ token }: { token: string }) {
  const id = useId();
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === '' || text.trim() === '') return;
    setBusy(true);
    setNote(null);
    try {
      const attachments = await Promise.all(
        files.map(async (file) => ({ name: file.name, data: await readAsBase64(file) })),
      );
      await guestCall(token, 'POST', '/proposals', z.unknown(), { name: name.trim(), text: text.trim(), attachments });
      localStorage.setItem(NAME_KEY, name.trim());
      setText('');
      setFiles([]);
      setNote({ text: 'Proposed. The owner sends it or dismisses it.', error: false });
    } catch (caught) {
      setNote({ text: caught instanceof Error ? caught.message : String(caught), error: true });
    } finally {
      setBusy(false);
    }
  };
  const pick = (list: FileList | null) => {
    const picked = [...(list ?? [])];
    const refused = picked.find(
      (file) => !(GUEST_IMAGE_TYPES as readonly string[]).includes(file.type) || file.size > GUEST_ATTACHMENT_MAX_BYTES,
    );
    if (refused) {
      setNote({ text: `${refused.name}: only PNG, JPEG, GIF or WebP images up to 5 MB`, error: true });
      return;
    }
    setFiles((before) => [...before, ...picked].slice(0, GUEST_ATTACHMENTS_MAX));
  };
  return (
    <form
      aria-label="Propose a message"
      onSubmit={(event) => void submit(event)}
      className="flex flex-none flex-col gap-2 border-t border-line bg-surface px-6 py-3"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        <div className="flex gap-2">
          <label htmlFor={`${id}-name`} className="sr-only">
            Your name
          </label>
          <input
            id={`${id}-name`}
            value={name}
            maxLength={60}
            placeholder="Your name"
            onChange={(event) => setName(event.target.value)}
            className={`${FIELD} w-48 flex-none`}
          />
          <span className="self-center text-xs text-neutral-700">
            Your message goes to the owner, who sends it to the agent or dismisses it.
          </span>
        </div>
        <label htmlFor={`${id}-text`} className="sr-only">
          Message
        </label>
        <textarea
          id={`${id}-text`}
          value={text}
          rows={3}
          maxLength={20_000}
          placeholder="Propose a message…"
          onChange={(event) => setText(event.target.value)}
          className={`${FIELD} resize-y`}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={picker}
            type="file"
            accept={GUEST_IMAGE_TYPES.join(',')}
            multiple
            hidden
            aria-label="Images"
            onChange={(event) => {
              pick(event.target.files);
              event.target.value = '';
            }}
          />
          <Button
            className="px-3 py-1.25 text-xs"
            disabled={files.length >= GUEST_ATTACHMENTS_MAX}
            onClick={() => picker.current?.click()}
          >
            Attach image
          </Button>
          {files.map((file, at) => (
            <span
              key={`${file.name}-${file.size}-${file.lastModified}`}
              className="flex items-center gap-1 rounded-full border border-line px-2 text-xs"
            >
              {file.name}
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                className="cursor-pointer"
                onClick={() => setFiles((before) => before.filter((_, index) => index !== at))}
              >
                ×
              </button>
            </span>
          ))}
          <span className="flex-1" />
          {note && (
            <span
              role={note.error ? 'alert' : 'status'}
              className={`text-xs ${note.error ? 'text-accent-700' : 'text-neutral-700'}`}
            >
              {note.text}
            </span>
          )}
          <Button
            type="submit"
            variant="primary"
            className="px-3 py-1.25 text-xs"
            disabled={busy || name.trim() === '' || text.trim() === ''}
          >
            {busy && <Spinner />}
            Propose
          </Button>
        </div>
      </div>
    </form>
  );
}
