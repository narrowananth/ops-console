import type {
  BrowserServerMessage,
  ElementCapture,
  PageDialog,
  PatchTabBody,
  Tab,
  Viewport,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { consolePx, consoleRect } from '../app/ui-store';
import { dropWhileAsking } from '../appearance/theme-css';
import { dispatchPress } from '../keybindings/commands';
import { useChooseFiles } from '../lib/queries';
import { createPainter, frameCache } from './frame-painter';
import { clampRatio, clampSide, customViewport, fillSize, fitScale, isFill, type Size, toPagePoint } from './geometry';
import { buttonName, isComposingKey, keyMessage, modifiersOf, onMac, pasteShortcut, wheelPixels } from './input';
import { readPastedFiles } from './pasted-files';
import { zoomLabel } from './tab-shortcuts';
import { usePageStream } from './use-page-stream';

/** Room kept around a device-sized page for its bezel. */
const BEZEL = 20;
const NOTICE_MS = 8000;
/** How long the agent's pointer stays after its last action. */
const AGENT_CURSOR_MS = 2500;

/** Where the agent last acted, in the stage's own pixels, and how; `seq` is new for each action, for its ripple. */
type AgentPointer = { left: number; top: number; action: string; seq: number };

type Pointer = {
  clientX: number;
  clientY: number;
  button: number;
  buttons: number;
  detail: number;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
};

/**
 * One tab's page: JPEG frames from `/browser/:tabId` on a canvas, and the operator's mouse, wheel, keys and paste sent
 * back as a person's. A Fill page takes the stage's size; a device page keeps its own and shrinks to fit. `overlay`
 * covers the page, for a blank tab or an error. While `picking`, the pointer picks an element instead of reaching the
 * page: the daemon highlights what is under it, a click goes to `onPicked` with the capture, and Escape calls `onPickEnd`.
 */
export function PageStage({
  tab,
  overlay,
  findBar,
  picking = false,
  onPicked,
  onPickEnd,
  onTab,
  onClosed,
  onViewport,
  onDialog,
}: {
  tab: Tab;
  overlay?: ReactNode;
  /** The Find bar, over the page's top right. */
  findBar?: ReactNode;
  picking?: boolean;
  onPicked?: (capture: ElementCapture) => void;
  onPickEnd?: () => void;
  onTab: (tab: Tab) => void;
  onClosed: () => void;
  /** A device page's new size, from its resize handles; without it the page has none. */
  onViewport?: (viewport: Viewport) => void;
  /** Answers the page's dialog; without it the dialog shows with no buttons, for a viewer that only watches. */
  onDialog?: (answer: NonNullable<PatchTabBody['dialog']>) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [framePage, setFramePage] = useState<Size | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [agentPointer, setAgentPointer] = useState<AgentPointer | null>(null);
  const [selectMenu, setSelectMenu] = useState<OpenSelect | null>(null);
  const fill = isFill(tab.viewport);
  const choose = useChooseFiles();
  const picker = useRef<HTMLInputElement>(null);
  // The element that takes the keys: a hidden text field, so the system's input method has something to type into.
  const keys = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  // Keys a console shortcut took on the way down: their release is not the page's either.
  const shortcutKeys = useRef(new Set<string>());

  const fillRef = useRef(fill);
  fillRef.current = fill;
  const paint = useMemo(
    () =>
      createPainter(
        () => canvas.current,
        (size) => setFramePage(size),
      ),
    [],
  );
  // The size the daemon was last asked for, so a stage that changes in a way that leaves it the same sends nothing.
  const asked = useRef<string | null>(null);
  const stageSize = () => {
    const node = stage.current;
    const size = node && fillSize({ width: node.clientWidth, height: node.clientHeight });
    return size ? { ...size, dpr: clampRatio(window.devicePixelRatio) } : null;
  };
  const { connected, lost, send } = usePageStream(
    tab.id,
    (message: BrowserServerMessage) => {
      if (message.type === 'tab') onTab(message.tab);
      else if (message.type === 'dialog') setNotice(message.message);
      else if (message.type === 'picked') onPicked?.(message.capture);
      else if (message.type === 'pick_failed') setNotice(message.message);
      else if (message.type === 'clipboard') {
        // `navigator.clipboard` is missing off a secure origin, which throws before any promise exists.
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(message.text))
          .catch(() => setNotice('The browser did not allow copying to the clipboard.'));
      } else if (message.type === 'select_menu') {
        const place = toStage(message.box);
        if (place) setSelectMenu({ ...message, place });
        else send({ type: 'select_choose', id: message.id, index: -1 });
      } else if (message.type === 'select_closed') {
        setSelectMenu((open) => (open?.id === message.id ? null : open));
      } else if (message.type === 'agent_cursor') {
        const target = canvas.current;
        const holder = stage.current;
        const size = pageRef.current;
        if (!target || !holder || !size || size.width <= 0 || size.height <= 0) return;
        const drawnBox = consoleRect(target.getBoundingClientRect());
        const stageBox = consoleRect(holder.getBoundingClientRect());
        setAgentPointer((last) => ({
          left: drawnBox.left - stageBox.left + (message.x * drawnBox.width) / size.width,
          top: drawnBox.top - stageBox.top + (message.y * drawnBox.height) / size.height,
          action: message.action,
          seq: (last?.seq ?? 0) + 1,
        }));
      } else if (message.type === 'recording_saved')
        setNotice(`${message.reason}: the recording is saved to the Output files as ${message.name}.`);
      else if (message.type === 'closed') onClosed();
    },
    (frame) => {
      frameCache.remember(tab.id, frame);
      paint(frame);
    },
    () => {
      const size = fillRef.current ? stageSize() : null;
      asked.current = size ? `${size.width}x${size.height}x${size.dpr}` : null;
      return size;
    },
  );

  // A tab watched a moment ago draws its last frame at once, before the browser's first paint of the stage, when that
  // frame is the stage's size; the stream's first frame replaces it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the stage first shows
  useLayoutEffect(() => {
    const last = frameCache.recall(tab.id);
    const node = stage.current;
    if (!last || !node) return;
    if (!fillRef.current || (last.width === node.clientWidth && last.height === node.clientHeight)) paint(last);
  }, []);

  // Fill asks the daemon for the stage's own size at each change: the observer fires once per frame drawn, and the
  // daemon takes the newest of what arrives while it works, so a drag is followed and not waited out.
  const askFill = useRef(() => {});
  askFill.current = () => {
    const size = fillRef.current ? stageSize() : null;
    if (!size) return;
    const key = `${size.width}x${size.height}x${size.dpr}`;
    if (asked.current === key) return;
    // Only a size that went out counts as asked: a socket still opening takes none, and the open asks again.
    if (send({ type: 'resize', ...size })) asked.current = key;
  };
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      setBox({ width: node.clientWidth, height: node.clientHeight });
      askFill.current();
    });
    observer.observe(node);
    setBox({ width: node.clientWidth, height: node.clientHeight });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (agentPointer === null) return;
    const timer = setTimeout(() => setAgentPointer(null), AGENT_CURSOR_MS);
    return () => clearTimeout(timer);
  }, [agentPointer]);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // A connect, or a switch to Fill from a device, asks for the stage's size again; the socket's own address carried it once.
  useEffect(() => {
    if (!connected) return;
    if (!fill) asked.current = null;
    askFill.current();
  }, [connected, fill]);

  const pickEnd = useRef(onPickEnd);
  pickEnd.current = onPickEnd;
  // The daemon forgets pick mode with the socket, so it starts again whenever the stream opens.
  useEffect(() => {
    if (!picking || !connected) return;
    send({ type: 'pick', action: 'start', x: 0, y: 0 });
    return () => {
      send({ type: 'pick', action: 'end', x: 0, y: 0 });
    };
  }, [picking, connected, send]);
  useEffect(() => {
    if (!picking) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key === 'Escape') pickEnd.current?.();
    };
    window.addEventListener('keydown', leave);
    return () => window.removeEventListener('keydown', leave);
  }, [picking]);
  const pickingRef = useRef(picking);
  pickingRef.current = picking;

  const page: Size | null =
    framePage ??
    (tab.viewport.width !== null && tab.viewport.height !== null
      ? { width: tab.viewport.width, height: tab.viewport.height }
      : null);
  const pageRef = useRef(page);
  pageRef.current = page;

  /** A box on the page, in its CSS pixels, as a box on the stage. */
  const toStage = (box: { x: number; y: number; width: number; height: number }) => {
    const target = canvas.current;
    const holder = stage.current;
    const size = pageRef.current;
    if (!target || !holder || !size || size.width <= 0 || size.height <= 0) return null;
    const drawnBox = consoleRect(target.getBoundingClientRect());
    const stageBox = consoleRect(holder.getBoundingClientRect());
    const kx = drawnBox.width / size.width;
    const ky = drawnBox.height / size.height;
    return {
      left: drawnBox.left - stageBox.left + box.x * kx,
      top: drawnBox.top - stageBox.top + box.y * ky,
      width: box.width * kx,
      height: box.height * ky,
    };
  };

  const pickAt = (action: 'hover' | 'click', event: Pointer) => {
    const target = canvas.current;
    const size = pageRef.current;
    if (!target || !size) return;
    send({
      type: 'pick',
      action,
      ...toPagePoint({ x: event.clientX, y: event.clientY }, target.getBoundingClientRect(), size),
    });
  };

  const message = (action: 'move' | 'down' | 'up', event: Pointer) => {
    const target = canvas.current;
    const size = pageRef.current;
    if (!target || !size) return;
    const point = toPagePoint({ x: event.clientX, y: event.clientY }, target.getBoundingClientRect(), size);
    const pressed = event.buttons & 1 ? 'left' : event.buttons & 4 ? 'middle' : event.buttons & 2 ? 'right' : 'none';
    send({
      type: 'mouse',
      action,
      ...point,
      button: action === 'move' ? pressed : buttonName(event.button),
      click_count: action === 'move' ? 0 : Math.min(3, Math.max(1, event.detail)),
      delta_x: 0,
      delta_y: 0,
      modifiers: modifiersOf(event),
    });
  };

  // Moves go out once per frame drawn, the latest only.
  const move = useRef<{ event: Pointer; frame: number } | null>(null);
  const dragging = useRef(false);
  const queueMove = (event: Pointer) => {
    if (move.current) {
      move.current.event = event;
      return;
    }
    const queued = {
      event,
      frame: requestAnimationFrame(() => {
        move.current = null;
        if (pickingRef.current) pickAt('hover', queued.event);
        else message('move', queued.event);
      }),
    };
    move.current = queued;
  };
  useEffect(
    () => () => {
      if (move.current) cancelAnimationFrame(move.current.frame);
    },
    [],
  );

  // A wheel listener that can stop the console from scrolling under the page needs `passive: false`. A trackpad swipe
  // sends a wheel event every few milliseconds: they are added up and sent once per frame drawn, at the newest place.
  const wheelPending = useRef<{ x: number; y: number; at: { x: number; y: number }; modifiers: number } | null>(null);
  const wheelFrame = useRef(0);
  const wheel = useRef((_event: WheelEvent) => {});
  wheel.current = (event) => {
    const target = canvas.current;
    const size = pageRef.current;
    if (!target || !size) return;
    event.preventDefault();
    const point = toPagePoint({ x: event.clientX, y: event.clientY }, target.getBoundingClientRect(), size);
    const travel = wheelPixels(event, size.height);
    const held = wheelPending.current;
    wheelPending.current = {
      x: (held?.x ?? 0) + travel.x,
      y: (held?.y ?? 0) + travel.y,
      at: point,
      modifiers: modifiersOf(event),
    };
    if (wheelFrame.current !== 0) return;
    wheelFrame.current = requestAnimationFrame(() => {
      wheelFrame.current = 0;
      const next = wheelPending.current;
      wheelPending.current = null;
      if (!next) return;
      send({
        type: 'mouse',
        action: 'wheel',
        ...next.at,
        button: 'none',
        click_count: 0,
        delta_x: next.x,
        delta_y: next.y,
        modifiers: next.modifiers,
      });
    });
  };
  useEffect(
    () => () => {
      if (wheelFrame.current !== 0) cancelAnimationFrame(wheelFrame.current);
    },
    [],
  );
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const onWheel = (event: WheelEvent) => wheel.current(event);
    target.addEventListener('wheel', onWheel, { passive: false });
    return () => target.removeEventListener('wheel', onWheel);
  }, []);

  // Pasted and dropped files go to the daemon, which gives them to a file field the page has.
  const sendFiles = async (list: File[], at?: { x: number; y: number }) => {
    if (list.length === 0) return;
    const { files, skipped } = await readPastedFiles(list);
    if (skipped > 0) setNotice(`${skipped} file${skipped === 1 ? ' was' : 's were'} too large or too many to send.`);
    if (files.length > 0) send({ type: 'paste', files, ...at });
  };
  const sendPaste = (text: string, files: File[]) => {
    if (text) send({ type: 'paste', text: text.slice(0, 100_000) });
    void sendFiles(files);
  };
  const pagePoint = (event: { clientX: number; clientY: number }) => {
    const target = canvas.current;
    const size = pageRef.current;
    return target && size
      ? toPagePoint({ x: event.clientX, y: event.clientY }, target.getBoundingClientRect(), size)
      : null;
  };
  const sendCompose = (text: string) => {
    if (text) send({ type: 'compose', text });
  };

  const scale = page && !fill ? fitScale(page, { width: box.width - BEZEL, height: box.height - BEZEL }) : 1;
  const drawn =
    page && !fill ? { width: Math.round(page.width * scale), height: Math.round(page.height * scale) } : undefined;

  return (
    <div
      ref={stage}
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-neutral-300"
    >
      <textarea
        ref={keys}
        aria-label={`${tab.title || 'Page'} (keyboard input)`}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        // Hidden, not removed: it holds the focus, and the input method draws its candidates beside it.
        className="pointer-events-none absolute top-0 left-0 size-px resize-none overflow-hidden border-0 p-0 opacity-0 outline-none"
        onFocus={() => send({ type: 'focus' })}
        onKeyDown={(event) => {
          // While picking, keys do not reach the page; Escape leaves pick mode.
          if (picking) {
            event.preventDefault();
            return;
          }
          // The input method owns these keys: the page gets the text it composes.
          if (isComposingKey(event.nativeEvent)) return;
          // The console's own shortcuts (reload, zoom, find, the palette…) run here, not in the page.
          if (dispatchPress(event.nativeEvent)) {
            shortcutKeys.current.add(event.code);
            return;
          }
          // A Mac sends no release for a key let go while Command was held.
          shortcutKeys.current.delete(event.code);
          const paste = pasteShortcut(event, onMac());
          // A Command+V paste arrives as its own event, with the clipboard.
          if (paste === 'native') return;
          event.preventDefault();
          if (paste === 'clipboard') {
            // A Mac's Control+V fires no paste event, so the clipboard is read by hand.
            // `navigator.clipboard` is missing off a secure origin, which throws before any promise exists.
            void Promise.resolve()
              .then(() => navigator.clipboard.readText())
              .then(
                (text) => sendPaste(text, []),
                () => setNotice('The browser did not allow reading the clipboard.'),
              );
            return;
          }
          send(keyMessage('down', event.nativeEvent, onMac()));
        }}
        onKeyUp={(event) => {
          if (shortcutKeys.current.delete(event.code)) return;
          if (picking || isComposingKey(event.nativeEvent) || pasteShortcut(event, onMac()) === 'native') return;
          event.preventDefault();
          send(keyMessage('up', event.nativeEvent, onMac()));
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          event.currentTarget.value = '';
          if (!picking) sendCompose(event.data);
        }}
        // Text an input method inserts with no composition, such as the emoji picker.
        onInput={(event) => {
          if (composing.current) return;
          const field = event.currentTarget;
          const text = field.value;
          field.value = '';
          if (text && !picking) sendCompose(text);
        }}
        onPaste={(event) => {
          event.preventDefault();
          if (picking) return;
          sendPaste(event.clipboardData.getData('text/plain'), [...event.clipboardData.files]);
        }}
      />
      <canvas
        ref={canvas}
        aria-label={tab.title || 'Page'}
        style={drawn}
        // Nothing shows before the first frame: an empty canvas would flash white.
        className={`${
          fill
            ? `absolute inset-0 size-full outline-none ${framePage === null ? 'invisible' : ''}`
            : 'flex-none rounded-3xl bg-white ring-8 ring-neutral-900 outline-none'
        } ${picking ? 'cursor-crosshair' : ''}`}
        onContextMenu={(event) => event.preventDefault()}
        // A file dropped on the page is the page's: without these Chrome would open it in the console's own tab.
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          if (picking) return;
          const at = pagePoint(event);
          if (at) void sendFiles([...event.dataTransfer.files], at);
        }}
        onMouseMove={(event) => {
          if (!dragging.current) queueMove(event);
        }}
        onMouseDown={(event) => {
          // The keys go to the hidden field; a click on the canvas would take the focus from it.
          event.preventDefault();
          keys.current?.focus({ preventScroll: true });
          if (picking) {
            if (event.button === 0) pickAt('click', event);
            return;
          }
          message('down', event);
          dragging.current = true;
          // A drag that leaves the page goes on, and its release is the page's.
          const track = (next: MouseEvent) => queueMove(next);
          const release = (next: MouseEvent) => {
            dragging.current = false;
            window.removeEventListener('mousemove', track);
            window.removeEventListener('mouseup', release);
            message('up', next);
          };
          window.addEventListener('mousemove', track);
          window.addEventListener('mouseup', release);
        }}
      />
      {onViewport && page && drawn && !overlay && (
        <ResizeHandles
          stage={box}
          drawn={drawn}
          page={page}
          scale={scale}
          onSize={(size) => onViewport(customViewport(size.width, size.height))}
        />
      )}
      {overlay && <div className="absolute inset-0 overflow-auto bg-card">{overlay}</div>}
      {agentPointer && <AgentCursor pointer={agentPointer} />}
      {findBar}
      <ZoomIndicator zoom={tab.zoom} below={Boolean(findBar)} />
      <div className="pointer-events-none absolute right-3 bottom-3 left-3 flex items-end justify-between gap-3">
        {tab.agent_active ? (
          <span
            role="status"
            className="flex items-center gap-2 rounded-full bg-neutral-900 px-3.5 py-1.5 text-xs text-bg shadow-md"
          >
            <span aria-hidden className="size-2 rounded-full bg-accent" />
            Agent is using this tab
          </span>
        ) : (
          <span />
        )}
        {tab.called_hosts.length > 0 && (
          <span
            title={`Hosts this page called: ${tab.called_hosts.join(', ')}. Nothing is blocked.`}
            className="pointer-events-auto min-w-0 truncate rounded-lg border border-line bg-card px-3 py-1.5 text-xs text-neutral-700 shadow-sm"
          >
            <b className="font-semibold">Called:</b> {tab.called_hosts.join(', ')}
          </span>
        )}
      </div>
      {selectMenu && (
        <SelectMenu
          key={selectMenu.id}
          menu={selectMenu}
          stageHeight={box.height}
          onChoose={(index) => {
            send({ type: 'select_choose', id: selectMenu.id, index });
            setSelectMenu(null);
            keys.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {tab.dialog && (
        <DialogPrompt key={`${tab.dialog.kind}:${tab.dialog.message}`} dialog={tab.dialog} onAnswer={onDialog} />
      )}
      {tab.file_chooser && (
        <div
          role="dialog"
          aria-label="The page asks for a file"
          className="absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-card px-3 py-2 text-xs shadow-md"
        >
          <span>{tab.file_chooser.multiple ? 'The page asks for files.' : 'The page asks for a file.'}</span>
          <input
            ref={picker}
            type="file"
            hidden
            multiple={tab.file_chooser.multiple}
            aria-label="Choose from this computer"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = '';
              if (files.length > 0) choose.mutate({ tabId: tab.id, files });
            }}
          />
          <button
            type="button"
            disabled={choose.isPending}
            onClick={() => picker.current?.click()}
            className="cursor-pointer rounded-md border border-line bg-card px-2.5 py-1 text-xs font-semibold hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Choose from this computer
          </button>
          <button
            type="button"
            disabled={choose.isPending}
            onClick={() => choose.mutate({ tabId: tab.id, files: [] })}
            className="cursor-pointer border-0 bg-transparent px-1 text-xs text-neutral-700 hover:text-text"
          >
            Cancel
          </button>
          {choose.isError && <span role="alert">{choose.error.message}</span>}
        </div>
      )}
      {framePage !== null && lost && (
        <div
          role="status"
          className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-neutral-900 px-3.5 py-1.5 text-xs text-bg shadow-md"
        >
          Lost the page. Reconnecting; clicks and keys are not sent.
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="absolute top-3 left-1/2 flex max-w-[80%] -translate-x-1/2 items-start gap-2 rounded-lg border border-line bg-card px-3 py-2 text-xs shadow-md"
        >
          <span className="min-w-0 flex-1 break-words">{notice}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setNotice(null)}
            className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}

/** The agent's pointer where it acts on the page, with a ripple for each click (t3code's AgentBrowserCursor). */
function AgentCursor({ pointer }: { pointer: AgentPointer }) {
  return (
    <div
      aria-hidden
      data-agent-cursor={pointer.action}
      style={{ left: pointer.left, top: pointer.top }}
      className="pointer-events-none absolute z-10 transition-[left,top] duration-200 ease-out"
    >
      {pointer.action === 'click' && (
        <span
          key={pointer.seq}
          className="absolute -top-3 -left-3 size-6 animate-ping rounded-full bg-accent/50 [animation-iteration-count:1]"
        />
      )}
      <svg aria-hidden width="18" height="20" viewBox="0 0 18 20" className="text-accent drop-shadow-md">
        <path
          d="M1 1l6.5 17 2.6-7.3L17 8.2z"
          fill="currentColor"
          stroke="white"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
      <span className="absolute top-5 left-3 rounded-full bg-neutral-900 px-2 py-0.5 text-[10px] whitespace-nowrap text-bg">
        Agent · {pointer.action}
      </span>
    </div>
  );
}

type SelectMessage = Extract<BrowserServerMessage, { type: 'select_menu' }>;
type OpenSelect = SelectMessage & { place: { left: number; top: number; width: number; height: number } };

/**
 * A page's `<select>` menu, which headless Chrome does not draw: the options under the select, its group names as
 * headings. The arrows, Home and End move, Enter or a click chooses, and Escape or a click outside closes it unchanged.
 */
function SelectMenu({
  menu,
  stageHeight,
  onChoose,
}: {
  menu: OpenSelect;
  stageHeight: number;
  onChoose: (index: number) => void;
}) {
  const [cursor, setCursor] = useState(menu.selected);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.focus({ preventScroll: true });
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, []);
  const usable = menu.options.flatMap((option, index) => (option.disabled ? [] : [index]));
  const step = (to: number | undefined) => {
    if (to === undefined) return;
    setCursor(to);
    list.current?.querySelector(`[data-index="${to}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const below = stageHeight - (menu.place.top + menu.place.height);
  const up = below < 160 && menu.place.top > below;
  let group: string | null = null;
  return (
    <>
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        className="absolute inset-0 z-30 cursor-default border-0 bg-transparent"
        onClick={() => onChoose(-1)}
      />
      <div
        ref={list}
        role="listbox"
        aria-label="Options"
        tabIndex={-1}
        aria-activedescendant={cursor >= 0 ? `${menu.id}-${cursor}` : undefined}
        onKeyDown={(event) => {
          const at = usable.indexOf(cursor);
          if (event.key === 'ArrowDown') step(usable[Math.min(usable.length - 1, at + 1)]);
          else if (event.key === 'ArrowUp') step(usable[Math.max(0, at - 1)]);
          else if (event.key === 'Home') step(usable[0]);
          else if (event.key === 'End') step(usable[usable.length - 1]);
          else if (event.key === 'Enter' || event.key === ' ') onChoose(cursor);
          else if (event.key === 'Escape' || event.key === 'Tab') onChoose(-1);
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
        style={{
          left: menu.place.left,
          minWidth: Math.max(120, menu.place.width),
          maxHeight: Math.max(120, up ? menu.place.top - 8 : below - 8),
          ...(up ? { bottom: stageHeight - menu.place.top + 2 } : { top: menu.place.top + menu.place.height + 2 }),
        }}
        className="absolute z-40 overflow-auto rounded-lg border border-line bg-popover py-1 text-[13px] shadow-lg outline-none"
      >
        {menu.options.map((option, index) => {
          const heading = option.group !== null && option.group !== group ? option.group : null;
          group = option.group;
          return (
            // A menu's options are fixed while it is open; the index is the option's place, which the page answers by.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <div key={index}>
              {heading && <div className="px-2.5 pt-1.5 pb-0.5 text-xs font-semibold text-neutral-600">{heading}</div>}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: the list takes the keys, as a select's does */}
              <div
                id={`${menu.id}-${index}`}
                data-index={index}
                role="option"
                tabIndex={-1}
                aria-selected={index === cursor}
                aria-disabled={option.disabled}
                onMouseEnter={() => !option.disabled && setCursor(index)}
                onClick={() => !option.disabled && onChoose(index)}
                className={`cursor-pointer px-2.5 py-1 whitespace-nowrap ${option.group !== null ? 'pl-5' : ''} ${option.disabled ? 'cursor-default text-neutral-500' : ''} ${index === cursor ? 'bg-neutral-200' : ''} ${index === menu.selected ? 'font-semibold' : ''}`}
              >
                {option.label || '\u00a0'}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

const DIALOG_TITLES: Record<PageDialog['kind'], string> = {
  alert: 'The page says',
  confirm: 'The page asks',
  prompt: 'The page asks',
  beforeunload: 'Leave this page?',
};

/**
 * The page's alert, confirm, prompt or leave-page question, over the page: the page's script waits until the operator
 * or the agent answers. Enter is OK, Escape is Cancel.
 */
function DialogPrompt({
  dialog,
  onAnswer,
}: {
  dialog: PageDialog;
  onAnswer?: (answer: NonNullable<PatchTabBody['dialog']>) => void;
}) {
  const [text, setText] = useState(dialog.default_value);
  const field = useRef<HTMLInputElement>(null);
  const ok = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dropWhileAsking();
    (field.current ?? ok.current)?.focus({ preventScroll: true });
  }, []);
  const answer = (accept: boolean) =>
    onAnswer?.(dialog.kind === 'prompt' && accept ? { accept, prompt_text: text } : { accept });
  const leave = dialog.kind === 'beforeunload';
  return (
    <div className="absolute inset-0 z-30 flex items-start justify-center bg-scrim/25 pt-16">
      <form
        role="alertdialog"
        aria-label={DIALOG_TITLES[dialog.kind]}
        onSubmit={(event) => {
          event.preventDefault();
          answer(true);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || dialog.kind === 'alert') return;
          event.preventDefault();
          event.stopPropagation();
          answer(false);
        }}
        className="flex w-[min(380px,calc(100%-32px))] flex-col gap-2.5 rounded-xl border border-line bg-card p-4 text-text shadow-2xl"
      >
        <h4 className="m-0 text-sm font-semibold">{DIALOG_TITLES[dialog.kind]}</h4>
        {dialog.message && (
          <p className="m-0 max-h-48 overflow-auto text-[13px] break-words whitespace-pre-wrap text-neutral-700">
            {dialog.message}
          </p>
        )}
        {dialog.kind === 'prompt' && (
          <input
            data-compact
            ref={field}
            aria-label="Answer"
            value={text}
            onChange={(event) => setText(event.target.value)}
            disabled={!onAnswer}
            className="rounded-md border border-divider bg-bg px-2 py-1 text-[13px] text-text outline-none focus:border-accent-400"
          />
        )}
        {onAnswer ? (
          <div className="flex justify-end gap-2">
            {dialog.kind !== 'alert' && (
              <button
                type="button"
                onClick={() => answer(false)}
                className="cursor-pointer rounded-md border border-divider bg-card px-3 py-1 text-xs font-semibold shadow-sm hover:bg-neutral-200"
              >
                {leave ? 'Stay' : 'Cancel'}
              </button>
            )}
            <button
              ref={ok}
              type="submit"
              className="cursor-pointer rounded-md border border-accent bg-accent px-3 py-1 text-xs font-semibold text-on-fill hover:bg-accent-600"
            >
              {leave ? 'Leave' : 'OK'}
            </button>
          </div>
        ) : (
          <p className="m-0 text-xs text-neutral-600">Waiting for an answer from the console or the agent.</p>
        )}
      </form>
    </div>
  );
}

type Edge = 'right' | 'bottom' | 'corner';

const HANDLES: {
  edge: Edge;
  label: string;
  className: string;
  place: (left: number, top: number, drawn: Size) => { left: number; top: number };
}[] = [
  {
    edge: 'right',
    label: "Resize the page's width",
    className: 'h-10 w-1.5 cursor-ew-resize',
    place: (left, top, drawn) => ({ left: left + drawn.width + 8, top: top + drawn.height / 2 - 20 }),
  },
  {
    edge: 'bottom',
    label: "Resize the page's height",
    className: 'h-1.5 w-10 cursor-ns-resize',
    place: (left, top, drawn) => ({ left: left + drawn.width / 2 - 20, top: top + drawn.height + 8 }),
  },
  {
    edge: 'corner',
    label: 'Resize the page',
    className: 'size-3 cursor-nwse-resize',
    place: (left, top, drawn) => ({ left: left + drawn.width + 4, top: top + drawn.height + 4 }),
  },
];

/**
 * Handles on a device page's right edge, bottom edge and corner (t3code's BrowserViewportResizeHandles): a drag shows
 * the new size in CSS pixels, and the release sets it as a custom size. The page is centred, so an edge moves half as
 * far as the drag grows it. A focused handle takes the arrow keys, 10 pixels a press, 50 with Shift.
 */
function ResizeHandles({
  stage,
  drawn,
  page,
  scale,
  onSize,
}: {
  stage: Size;
  drawn: Size;
  page: Size;
  scale: number;
  onSize: (size: Size) => void;
}) {
  const [dragging, setDragging] = useState<Size | null>(null);
  const left = (stage.width - drawn.width) / 2;
  const top = (stage.height - drawn.height) / 2;
  const start = (edge: Edge, event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const from = { x: event.clientX, y: event.clientY };
    const sizeAt = (next: PointerEvent): Size => ({
      width: edge === 'bottom' ? page.width : clampSide(page.width + (consolePx(next.clientX - from.x) * 2) / scale),
      height: edge === 'right' ? page.height : clampSide(page.height + (consolePx(next.clientY - from.y) * 2) / scale),
    });
    let last: Size = page;
    const move = (next: PointerEvent) => {
      last = sizeAt(next);
      setDragging(last);
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      setDragging(null);
      if (last.width !== page.width || last.height !== page.height) onSize(last);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };
  const shown = dragging && { width: dragging.width * scale, height: dragging.height * scale };
  return (
    <>
      {HANDLES.map((handle) => (
        // biome-ignore lint/a11y/useSemanticElements: a grip that resizes is a separator; <hr> cannot take focus or drags
        <div
          key={handle.edge}
          role="separator"
          tabIndex={0}
          aria-orientation={handle.edge === 'bottom' ? 'horizontal' : 'vertical'}
          aria-label={handle.label}
          aria-valuenow={handle.edge === 'bottom' ? page.height : page.width}
          aria-valuemin={240}
          aria-valuemax={3840}
          title={`${handle.label}: drag, or use the arrow keys`}
          onPointerDown={(event) => start(handle.edge, event)}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 50 : 10;
            const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
            const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
            const width = handle.edge === 'bottom' ? 0 : dx;
            const height = handle.edge === 'right' ? 0 : dy;
            if (width === 0 && height === 0) return;
            event.preventDefault();
            onSize({ width: clampSide(page.width + width), height: clampSide(page.height + height) });
          }}
          style={handle.place(left, top, drawn)}
          className={`absolute z-10 touch-none rounded-full bg-neutral-500 opacity-60 outline-none hover:bg-accent hover:opacity-100 focus-visible:bg-accent focus-visible:opacity-100 ${handle.className}`}
        />
      ))}
      {dragging && shown && (
        <>
          <div
            aria-hidden
            style={{
              left: (stage.width - shown.width) / 2,
              top: (stage.height - shown.height) / 2,
              width: shown.width,
              height: shown.height,
            }}
            className="pointer-events-none absolute z-10 rounded-3xl border-2 border-dashed border-accent"
          />
          <div
            role="status"
            className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-full bg-neutral-900 px-3 py-1 font-mono text-xs text-bg"
          >
            {dragging.width}×{dragging.height}
          </div>
        </>
      )}
    </>
  );
}

const ZOOM_SHOWN_MS = 1500;

/** The page's zoom for a moment after it changes, at the stage's top right, under the Find bar (t3code's ZoomIndicator). */
function ZoomIndicator({ zoom, below }: { zoom: number; below: boolean }) {
  const [shown, setShown] = useState(false);
  const last = useRef(zoom);
  useEffect(() => {
    if (Math.abs(last.current - zoom) < 0.001) return;
    last.current = zoom;
    setShown(true);
    const timer = setTimeout(() => setShown(false), ZOOM_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [zoom]);
  return (
    <div
      role="status"
      aria-label="Zoom"
      aria-hidden={!shown}
      className={`pointer-events-none absolute right-3 z-20 ${below ? 'top-14' : 'top-3'} rounded-full border border-line bg-card px-2.5 py-1 font-mono text-xs shadow-md transition-all duration-200 ${shown ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0'}`}
    >
      {zoomLabel(zoom)}
    </div>
  );
}
