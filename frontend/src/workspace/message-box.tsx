import {
  type Attachment,
  fileToken,
  namesInText,
  PASTED_TEXT_NAME,
  type Repo,
  type Session,
  SessionKind,
  type SkillRef,
  withAttachments,
  withElementPicks,
} from '@ops-console/shared';
import { type CSSProperties, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { consoleRect, consoleWindow } from '../app/ui-store';
import { useIncomingFiles, useIncomingPicks } from '../browser/element-picks';
import { AttachmentViewer, attachmentAddress, type Viewed } from '../components/ui/attachment-viewer';
import { Dropdown } from '../components/ui/dropdown';
import { apiBlob } from '../lib/api';
import { useComposerRichTextValue } from '../lib/composer-settings';
import { keepPastedSecret, useRepoSessions } from '../lib/queries';
import { AttachmentChips } from './attachment-chips';
import { AttachButton, filesIn, type useAttachments } from './attachments';
import { CODE_LANGUAGES } from './composer-markdown';
import { type ComposerCommand, useComposerMenus } from './composer-menus';
import { type CopiedMessage, copiedFor, rememberCopy } from './copied-message';
import { ImageAnnotation } from './image-annotation';
import {
  CHIP_CLASS,
  dragsSession,
  type KnownNames,
  sessionDropped,
  sessionIdOfLink,
  sessionLink,
  type Token,
  taggable,
} from './mentions';
import { MessageEditor, type MessageEditorHandle } from './message-editor';
import { lengthCount, tooLongNote } from './message-length';
import { PastedSecretDialog } from './pasted-secret-dialog';
import { findSecrets, maskPasted } from './pasted-secrets';
import { type PastedText, PastedTextEditor } from './pasted-text-editor';
import { PickedChips, type useElementPicks } from './picked-elements';
import { bytesOf, type UnpackedMessage } from './queued-message';

type Carried = UnpackedMessage['picks'];
type Change<T> = T | ((now: T) => T);

/**
 * A message being written, wherever it is kept: the composer's Draft, or the edit of the last prompt. The box draws and
 * changes it; the page that holds it sends it.
 */
export type MessageDraft = {
  text: string;
  setText: (next: Change<string>) => void;
  /** The skills picked from the menu: one runs when the message opens with its name. */
  skills: SkillRef[];
  setSkills: (next: Change<SkillRef[]>) => void;
  /** Picked-element blocks a message taken back or copied carried: they go out again with the message. */
  carried: Carried;
  setCarried: (next: Change<Carried>) => void;
  attachments: ReturnType<typeof useAttachments>;
  elements: ReturnType<typeof useElementPicks>;
};

/** What a draft sends: the text with its elements and its files listed, and the skill when the text opens with its name. */
export function outgoing(draft: MessageDraft) {
  const attached = draft.attachments.items.map((item) => item.name);
  const files = draft.attachments.saved(attached);
  const text = withAttachments(
    [withElementPicks(draft.text.trim(), draft.elements.forMessage()), ...draft.carried.map((one) => one.block)]
      .filter(Boolean)
      .join('\n\n'),
    files,
  );
  // A pick holds only while the text still opens with exactly that name: `$pre` is not the picked `pr`.
  const first = draft.text.split(/\s/, 1)[0];
  const skill = draft.skills.find((one) => first === `$${one.name}` || first === `/${one.name}`);
  return {
    text,
    skill,
    attached,
    empty:
      draft.text.trim() === '' && files.length === 0 && draft.elements.picks.length === 0 && draft.carried.length === 0,
    uploading: draft.attachments.uploading(attached),
  };
}

/** A sent message's listed files as the saved files a box holds. */
export const listedAsSaved = (files: UnpackedMessage['files']): Attachment[] =>
  files.map((file) => ({
    name: file.name,
    path: file.path,
    type: file.type ?? 'application/octet-stream',
    size: bytesOf(file.sizeLabel),
  }));

/** Takes every chip of the file `name` out of `text`, with the space after it. */
const withoutFile = (text: string, name: string) =>
  text
    .split(`${fileToken(name)} `)
    .join('')
    .split(fileToken(name))
    .join('');

/**
 * The message box of a Session: picked elements, carried elements and files above the text; the text with its chips
 * and the `$`, `@`, `/`, `#` and `&` menus; Attach, drop and paste of files; and a toolbar the page fills. A file stays
 * in the message until its × takes it out or the message is sent: a chip taken out of the text leaves its file in the
 * row above the box.
 */
export function MessageBox({
  session,
  repos,
  commands: sessionCommands,
  draft,
  label,
  placeholder,
  handle,
  takesPicks,
  onFirstKey,
  onSubmit,
  onKey,
  status,
  toolbar,
  above,
  length,
}: {
  session: Session;
  repos: Repo[];
  /** What the `/` menu lists besides `skills` and `files`: the actions of the Session's view. */
  commands: ComposerCommand[];
  draft: MessageDraft;
  label: string;
  placeholder: string;
  /** The page's hold on the text box, for focus. */
  handle?: RefObject<MessageEditorHandle>;
  /** Elements picked in the Browser panel land in this box; one box of the Session takes them at a time. */
  takesPicks: boolean;
  onFirstKey?: () => void;
  /** Enter. */
  onSubmit: () => void;
  /** Sees each key the open menu leaves; true means it was handled (prompt recall) and the editor leaves it. */
  onKey?: (event: KeyboardEvent) => boolean;
  /** Inside the box's frame, above the text: the stash menu. */
  above?: ReactNode;
  /** Beside Attach: what went wrong with the last send. */
  status?: ReactNode;
  /** The right of the toolbar: the page's buttons. */
  toolbar: ReactNode;
  /**
   * The characters the page sends, its own additions (Cites, review comments) included; the draft's own when left out.
   * Near the cap the box counts them, and past it says by how much.
   */
  length?: number;
}) {
  const id = session.id;
  const { text, setText, attachments, elements } = draft;
  const sending = length ?? outgoing(draft).text.length;
  const tooLong = tooLongNote(sending);
  const count = lengthCount(sending);
  const sessions = useRepoSessions();
  const own = useRef<MessageEditorHandle>(null);
  // The box the menus open against.
  const frame = useRef<HTMLDivElement>(null);
  const editor = handle ?? own;
  // The `$`, `@`, `/`, `#` or `&` word before the cursor, which a menu is open for.
  const [token, setToken] = useState<Token | null>(null);
  // An attached file open over the page.
  const [viewed, setViewed] = useState<Viewed | null>(null);
  // A pasted text file open to edit.
  const [editing, setEditing] = useState<PastedText | null>(null);
  // A drag carrying files is over the message box.
  const [dropping, setDropping] = useState(false);
  // What a paste could not bring back, until the next paste.
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const richText = useComposerRichTextValue();
  // The code block the cursor is in, for the language picker.
  const [fence, setFence] = useState<{ language: string } | null>(null);
  // The pasted secret whose chip was clicked.
  const [secretChip, setSecretChip] = useState<string | null>(null);
  // An attached image open to draw on.
  const [annotating, setAnnotating] = useState<{ name: string; image: Blob } | null>(null);
  // A pasted key, token or password goes to the daemon; the message carries its placeholder (ADR 0004).
  const maskSecrets = (pasted: string): Promise<string> | null => {
    const found = findSecrets(pasted);
    if (found.length === 0) return null;
    setPasteNote(null);
    return maskPasted(id, pasted, found, (value) => keepPastedSecret(id, value)).catch((failure: unknown) => {
      setPasteNote(
        `Nothing pasted: the console could not keep the secret in it. ${failure instanceof Error ? failure.message : ''}`.trim(),
      );
      return '';
    });
  };
  const languages =
    fence && !CODE_LANGUAGES.some((one) => one.value === fence.language)
      ? [...CODE_LANGUAGES, { value: fence.language, label: fence.language }]
      : CODE_LANGUAGES;
  // The crops of picked elements show in the picks' own row.
  const crops = elements.picks.flatMap((pick) => (pick.crop ? [pick.crop] : []));
  const inText = new Set(namesInText(text));
  // Pasted text stays a card above the box; any other file goes into the text as a chip where the cursor is.
  const addFiles = (dropped: File[]) => {
    for (const name of attachments.add(dropped)) {
      if (PASTED_TEXT_NAME.test(name)) continue;
      editor.current?.insertFile(name);
    }
  };
  // The × on a file, in the text or in the row: the file leaves the message, and every chip of it the text.
  const removeFile = (name: string) => {
    attachments.remove([name]);
    setText((now) => withoutFile(now, name));
  };
  const openFile = (name: string) => {
    const item = attachments.find(name);
    if (item?.file) setViewed({ name, file: item.file });
    else if (item?.saved) setViewed({ name, path: item.saved.path });
  };
  // A copy from this box keeps its attached files, so a paste into another Session's box brings them along.
  const copiedText = (selected: string) => {
    const listed = attachments.saved(namesInText(selected)).map(({ name, path, type }) => ({ name, path, type }));
    rememberCopy({ text: selected, files: listed, picks: [], skill: null });
  };
  // A file this box holds whose chip is not in the text, as after a cut or Backspace, goes back in as the same file.
  // Any other file the words name gets a file of its own: fetched from where the copied message had it, or copied from
  // this box's own, so two chips never share one file.
  const pasteMessage = (pasted: string): boolean => {
    // A copied Session link comes in as the Session's chip, as an `@` pick of it would (t3code).
    const linked = sessionIdOfLink(pasted);
    const named = linked === null ? undefined : sessions.data?.find((one) => one.id === linked);
    if (named) {
      mentionSession(named);
      return true;
    }
    return pasteCopied(pasted);
  };
  const mentionSession = (one: { id: string; title: string }) => {
    if (one.id === id) return;
    editor.current?.insertMessage(`${sessionLink(one.title, one.id)} `);
  };
  const pasteCopied = (pasted: string): boolean => {
    const copied = copiedFor(pasted);
    const named = namesInText(pasted);
    // The copy names this box's own file only when it lists the same saved file, as a copy from this box does.
    const ownFile = (name: string) => {
      const listed = copied?.files.find((file) => file.name === name);
      const own = attachments.find(name);
      return own !== undefined && (listed === undefined || listed.path === own.saved?.path);
    };
    const placedAgain = (name: string) => ownFile(name) && !inText.has(name);
    const wanted = named.filter((name) => !placedAgain(name));
    const loose = (copied?.files ?? []).filter((file) => !named.includes(file.name) && !placedAgain(file.name));
    // Words copied from the console come back as they were, chips included; text from anywhere else is the editor's.
    if (!copied && wanted.length === 0) return false;
    void bringBack(pasted, copied, wanted, loose);
    return true;
  };
  const bringBack = async (
    pasted: string,
    copied: CopiedMessage | null,
    wanted: string[],
    loose: NonNullable<CopiedMessage>['files'],
  ) => {
    setPasteNote(null);
    const listed = new Map((copied?.files ?? []).map((file) => [file.name, file]));
    const fetched: File[] = [];
    const left: string[] = [];
    for (const name of [...wanted, ...loose.map((file) => file.name)]) {
      const own = attachments.find(name);
      const file = listed.get(name);
      const mine = own !== undefined && (file === undefined || file.path === own.saved?.path);
      const path = mine ? own?.saved?.path : file?.path;
      try {
        const blob = (mine ? own?.file : null) ?? (path ? await apiBlob(attachmentAddress(path)) : null);
        if (!blob) throw new Error('nothing to fetch');
        fetched.push(new File([blob], name, { type: file?.type ?? blob.type }));
      } catch {
        left.push(name);
      }
    }
    let next = pasted;
    // One call, so two files of one name get two names; a file whose name was taken goes under its new name in the words.
    const names = attachments.add(fetched);
    fetched.forEach((file, index) => {
      const now = names[index];
      if (now && now !== file.name) next = next.split(fileToken(file.name)).join(fileToken(now));
    });
    for (const name of left.filter((one) => wanted.includes(one))) next = withoutFile(next, name);
    const picks = copied?.picks ?? [];
    if (picks.length > 0)
      draft.setCarried((now) => [...now, ...picks.filter((pick) => !now.some((one) => one.block === pick.block))]);
    const skill = copied?.skill;
    if (skill)
      draft.setSkills((now) => [
        ...now.filter((one) => one.name !== skill.name),
        { kind: skill.kind, name: skill.name },
      ]);
    editor.current?.insertMessage(next);
    if (left.length > 0)
      setPasteNote(`Not brought back: ${left.join(', ')}. The file is gone, or was not copied with the words.`);
  };
  // An element picked in the Browser panel or a tab's window lands here with its crop attached.
  useIncomingPicks(id, elements.add, takesPicks);
  // So does a screenshot marked up there.
  useIncomingFiles(id, addFiles, takesPicks);
  // Side chats ask beside a Session that works in a folder of its own (docs/specs/composer-and-conversation.md).
  const sideChats =
    (session.kind === SessionKind.Repo || session.kind === SessionKind.Anonymous) && session.pr_action === null;
  const commands: ComposerCommand[] = [
    ...sessionCommands,
    ...(sideChats
      ? [
          {
            name: 'side',
            description: 'Ask a side question in a side chat; this Session keeps working',
            run: () => editor.current?.insertText('/side '),
          },
          {
            name: 'btw',
            description: 'By the way: a side question in a side chat',
            run: () => editor.current?.insertText('/btw '),
          },
        ]
      : []),
    ...(session.supports.goals !== 'none'
      ? [
          {
            name: 'goal',
            description: 'Set a goal the agent works toward across turns; /goal shows it, /goal clear removes it',
            run: () => editor.current?.insertText('/goal '),
          },
        ]
      : []),
    ...(session.supports.compact
      ? [
          {
            name: 'compact',
            description: 'Shorten the conversation to free up context',
            run: () => editor.current?.insertText('/compact'),
          },
        ]
      : []),
    {
      name: 'clear',
      description: 'Start a fresh agent session here; the conversation so far stays above a line',
      run: () => editor.current?.insertText('/clear'),
    },
    { name: 'skills', description: 'Pick a skill to run', run: () => editor.current?.insertText('$') },
    { name: 'files', description: 'Search files to mention', run: () => editor.current?.insertText('@') },
  ];
  // A typed `&name` is a chip when it names a Repo this Session may open, as the menu lists them.
  // Another Repo opens to a Repo or an Anonymous Session's own run, not to a pull request's.
  const reposEnabled =
    (session.kind === SessionKind.Repo || session.kind === SessionKind.Anonymous) && session.pr_action === null;
  const known: KnownNames = {
    repos: reposEnabled
      ? new Set(repos.filter((repo) => repo.id !== session.repo_id && taggable(repo.name)).map((repo) => repo.name))
      : undefined,
  };
  const composerMenus = useComposerMenus({
    sessionId: id,
    token,
    enabled: session.kind === SessionKind.Repo || session.kind === SessionKind.Anonymous,
    repos,
    reposEnabled,
    ownRepoId: session.repo_id,
    commands,
    replaceToken: (raw) => editor.current?.replaceToken(raw),
    onSkill: (chosen) =>
      draft.setSkills((now) => [
        ...now.filter((one) => one.name !== chosen.name),
        { kind: chosen.kind, name: chosen.name },
      ]),
  });

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping files is a shortcut; Attach files does the same */}
      <div
        ref={frame}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files') && !dragsSession(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDropping(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
        }}
        onDrop={(event) => {
          setDropping(false);
          // A Session dragged from the Sessions list goes in as its chip.
          const dropped = sessionDropped(event.dataTransfer);
          if (dropped) {
            event.preventDefault();
            mentionSession(dropped);
            return;
          }
          const files = filesIn(event.dataTransfer);
          if (files.length === 0) return;
          event.preventDefault();
          addFiles(files);
        }}
        className={`relative rounded-3xl border bg-card shadow-md transition-[border-color,box-shadow] focus-within:border-accent-400 focus-within:shadow-[0_0_0_3px_var(--color-accent-100)] ${dropping ? 'border-dashed border-accent-400 bg-accent-100' : 'border-divider'}`}
      >
        {composerMenus.menu && <MenuLayer anchor={frame}>{composerMenus.menu}</MenuLayer>}
        {above}
        <PickedChips
          picks={elements.picks}
          thumb={(name) => attachments.find(name)?.preview ?? null}
          onOpen={openFile}
          onRemove={elements.remove}
        />
        {draft.carried.length > 0 && (
          <ul
            aria-label="Elements carried from the message taken back"
            className="m-0 flex list-none flex-wrap gap-1.5 px-4 pt-3 pb-0"
          >
            {draft.carried.map((one) => (
              <li key={one.block} className={CHIP_CLASS.file} title={`${one.selector} on ${one.page}`}>
                <span className="min-w-0 truncate">Element {one.selector || one.page}</span>
                <button
                  type="button"
                  aria-label={`Leave out the element ${one.selector || one.page}`}
                  onClick={() => draft.setCarried((now) => now.filter((other) => other.block !== one.block))}
                  className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <AttachmentChips
          items={attachments.items.filter(
            (item) => !crops.includes(item.name) && !(inText.has(item.name) && item.error === null),
          )}
          onOpen={openFile}
          onEdit={(name) => {
            const item = attachments.find(name);
            if (item?.file) setEditing({ name, file: item.file });
            else if (item?.saved) setEditing({ name, path: item.saved.path });
          }}
          onRemove={removeFile}
        />
        {pasteNote !== null && (
          <p role="status" className="m-0 flex items-start gap-2 px-4 pt-3 text-xs text-accent-700">
            <span className="min-w-0 flex-1">{pasteNote}</span>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setPasteNote(null)}
              className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
            >
              ×
            </button>
          </p>
        )}
        <MessageEditor
          ref={editor}
          label={label}
          value={text}
          onToken={setToken}
          known={known}
          activeId={composerMenus.activeId}
          placeholder={placeholder}
          onChange={(next) => {
            if (text === '' && next !== '') onFirstKey?.();
            setText(next);
          }}
          onOpenFile={openFile}
          onRemoveFile={removeFile}
          onPasteFiles={addFiles}
          onPasteMessage={pasteMessage}
          onCopyText={copiedText}
          onSubmit={onSubmit}
          onKey={(event) => composerMenus.onKey(event) || (onKey?.(event) ?? false)}
          messageLength={sending}
          richText={richText}
          onFence={setFence}
          onSecretChip={setSecretChip}
          maskSecrets={maskSecrets}
        />
        {tooLong && (
          <p role="alert" data-composer-validation="prompt-length" className="m-0 px-4 pb-1 text-xs text-accent-700">
            {tooLong}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-1 pb-3">
          <AttachButton onFiles={addFiles} />
          {richText && fence && (
            <Dropdown
              variant="chip"
              label="Code block language"
              caption="Code"
              value={fence.language}
              options={languages}
              onChange={(language) => editor.current?.setCodeLanguage(language)}
              searchable
              listClassName="w-56"
            />
          )}
          {status}
          {count && (
            <span
              data-composer-count
              title="Characters in the message, of the 120,000 it may hold"
              className={`text-xs tabular-nums ${tooLong ? 'text-accent-700' : 'text-neutral-700'}`}
            >
              {count}
            </span>
          )}
          <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">{toolbar}</span>
        </div>
      </div>
      {viewed && (
        <AttachmentViewer
          viewed={viewed}
          onClose={() => setViewed(null)}
          onAnnotate={(image) => {
            setViewed(null);
            setAnnotating({ name: viewed.name, image });
          }}
        />
      )}
      {annotating && (
        <ImageAnnotation
          name={annotating.name}
          file={annotating.image}
          onClose={() => setAnnotating(null)}
          onSave={(annotated) => {
            attachments.replace(annotating.name, annotated);
            setAnnotating(null);
          }}
        />
      )}
      {secretChip && (
        <PastedSecretDialog
          sessionId={id}
          placeholder={secretChip}
          onClose={() => setSecretChip(null)}
          onRemove={() => {
            setText((now) => now.split(secretChip).join(''));
            setSecretChip(null);
          }}
          onPasteAsIs={(value) => {
            setText((now) => now.split(secretChip).join(value));
            setSecretChip(null);
          }}
        />
      )}
      {editing && (
        <PastedTextEditor
          sessionId={id}
          pasted={editing}
          onClose={() => setEditing(null)}
          onSave={(next) => {
            // Nothing left to send: the file goes, and its card with it.
            if (next.trim() === '') attachments.remove([editing.name]);
            else attachments.rewrite(editing.name, next);
            setEditing(null);
          }}
          onClear={() => {
            attachments.remove([editing.name]);
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

/** Room between a menu and the box, a menu's tallest, and the room above under which it opens below instead. */
const MENU_GAP = 6;
const MENU_MAX = 288;
const MENU_FLIP = 200;

/**
 * Draws a composer menu over the page, outside any list that scrolls, so it always shows whole: above the box when
 * there is room, else below it, no taller than the room, scrolling inside. It follows the box as it scrolls and grows.
 */
function MenuLayer({ anchor, children }: { anchor: RefObject<HTMLElement>; children: ReactNode }) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    const box = anchor.current;
    if (!box) return;
    const measure = () => {
      // The page may be zoomed to the display size: place the menu in the console's own pixels.
      const at = consoleRect(box.getBoundingClientRect());
      const windowHeight = consoleWindow().height;
      const above = at.top - MENU_GAP * 2;
      const below = windowHeight - at.bottom - MENU_GAP * 2;
      const up = above >= MENU_FLIP || above >= below;
      setPlace({
        position: 'fixed',
        left: at.left,
        width: at.width,
        maxHeight: Math.max(0, Math.min(MENU_MAX, up ? above : below)),
        ...(up ? { bottom: windowHeight - at.top + MENU_GAP } : { top: at.bottom + MENU_GAP }),
      });
    };
    measure();
    const grows = new ResizeObserver(measure);
    grows.observe(box);
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      grows.disconnect();
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [anchor]);
  if (place === null) return null;
  return createPortal(
    <div style={place} className="z-50 flex flex-col">
      {children}
    </div>,
    document.body,
  );
}
