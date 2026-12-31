import { WS_PROTOCOL } from '@ops-console/shared';
import '@xterm/xterm/css/xterm.css';
import type { ILink, ITerminalAddon, Terminal } from '@xterm/xterm';
import { type MutableRefObject, useEffect, useRef } from 'react';
import { DISPLAY_ZOOM, useUi } from '../../app/ui-store';
import { type TerminalLook, useTerminalLook } from '../../appearance/terminal-look';
import { dispatchPress } from '../../keybindings/commands';
import { isMacPlatform } from '../../keybindings/match';
import { copyText } from '../../lib/clipboard';
import { sessionToken, socketUrl } from '../../lib/session';
import { findLinks, type TerminalLink } from './terminal-links';

const TERMINAL_BG = '#0f0e0e';
/** Find's marks: xterm takes `#RRGGBB` only, so these cannot be theme variables. */
const FIND_MATCH = '#5c4a1e';
const FIND_ACTIVE = '#b5651d';

const SCROLLBACK_LINES = 5000;

/** The names WebGL gives a renderer that runs on the CPU: Chrome's, Mesa's and Windows' own. */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|basic render/i;
let graphicsChip: boolean | undefined;

/** Whether WebGL draws on a graphics chip here, asked once. Without one it draws on the CPU, and saves nothing. */
function hasGraphicsChip(): boolean {
  if (graphicsChip === undefined) {
    const gl = document.createElement('canvas').getContext('webgl2');
    const names = gl?.getExtension('WEBGL_debug_renderer_info');
    graphicsChip =
      gl !== null && !SOFTWARE_RENDERER.test(String(gl.getParameter(names?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return graphicsChip;
}

/**
 * What a press does to the clipboard off macOS, where Ctrl+C and Ctrl+V are the shell's: Ctrl+Shift+C, and Ctrl+C
 * while text is selected, copy; Ctrl+Shift+V pastes. On macOS Cmd+C and Cmd+V reach xterm as the browser's own copy
 * and paste.
 */
function clipboardKey(event: KeyboardEvent, selected: boolean): 'copy' | 'paste' | null {
  if (isMacPlatform() || !event.ctrlKey || event.altKey || event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'c' && (event.shiftKey || selected)) return 'copy';
  if (key === 'v' && event.shiftKey) return 'paste';
  return null;
}

/** A parsed message: its output, a clear, or null for anything else, which goes to `onMessage`. */
function readMessage(message: unknown): { output: string } | 'clear' | null {
  if (typeof message !== 'object' || message === null || !('type' in message)) return null;
  if (message.type === 'clear') return 'clear';
  if (message.type !== 'output') return null;
  return 'data' in message && typeof message.data === 'string' ? { output: message.data } : null;
}

/** Selected text with the buffer lines it spans, from 1. */
export type TerminalSelection = { text: string; from: number; to: number };

/** Find's count of matches and the one on show, from 1; 0 of 0 for none. */
export type FindResults = { index: number; count: number };

/** What a terminal's menu, its Find bar and its keys do to the screen. */
export type TerminalControl = {
  selection(): TerminalSelection | null;
  selectAll(): void;
  /** Types the text as a paste, in brackets when the program asked for them. */
  paste(text: string): void;
  /** Asks the daemon to clear: every viewer clears, and the kept output goes. A view that only watches clears alone. */
  clear(): void;
  scrollToBottom(): void;
  find(query: string, options?: { backwards?: boolean; caseSensitive?: boolean; regex?: boolean }): void;
  endFind(): void;
  focus(): void;
};

/** The rows around buffer row `row` (from 0) that one long line wrapped onto, joined, with each character's cell. */
function logicalLine(terminal: Terminal, row: number): { text: string; cells: { x: number; y: number }[] } {
  const buffer = terminal.buffer.active;
  let first = row;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
  let last = row;
  while (buffer.getLine(last + 1)?.isWrapped) last += 1;
  let text = '';
  const cells: { x: number; y: number }[] = [];
  for (let y = first; y <= last; y++) {
    const line = buffer.getLine(y);
    if (!line) break;
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      for (let i = 0; i < chars.length; i++) cells.push({ x, y });
      text += chars;
    }
  }
  const trimmed = text.trimEnd();
  return { text: trimmed, cells: cells.slice(0, trimmed.length) };
}

/** The links that touch buffer row `row` (from 1, as xterm asks), each over the cells it covers. */
function linksOn(terminal: Terminal, row: number, open: (link: TerminalLink) => void, host: HTMLElement): ILink[] {
  const line = logicalLine(terminal, row - 1);
  const mac = isMacPlatform();
  const hint = `${mac ? 'Cmd' : 'Ctrl'}-click to open`;
  return findLinks(line.text).flatMap((link) => {
    const start = line.cells[link.start];
    const end = line.cells[link.end - 1];
    if (!start || !end || start.y + 1 > row || end.y + 1 < row) return [];
    return [
      {
        range: { start: { x: start.x + 1, y: start.y + 1 }, end: { x: end.x + 1, y: end.y + 1 } },
        text: link.text,
        decorations: { underline: true, pointerCursor: true },
        activate: (event: MouseEvent) => {
          if (mac ? event.metaKey : event.ctrlKey) open(link);
        },
        hover: () => {
          host.title = `${link.kind === 'url' ? link.url : link.text}\n${hint}`;
        },
        leave: () => host.removeAttribute('title'),
      },
    ];
  });
}

/**
 * A terminal drawn from a daemon socket at `path`, sized to its box. The box tells the daemon its columns and rows on
 * open and on every change. `{ type: 'output', data }` messages go to the screen, a frame at a time, and `{ type:
 * 'clear' }` clears it; every other message goes to `onMessage` as parsed JSON. With `interactive`, keys and paste go
 * back as `{ type: 'input', data }`; without, the socket only watches (`?observe`). `socketRef` holds the open socket
 * for a caller that sends more, `controlRef` the screen's menu actions. `onLink` gets a link the operator Cmd-clicked
 * (Ctrl-click off a Mac). A `hidden` view is invisible but keeps its box, its socket and its screen, so showing it
 * again costs nothing and xterm can measure it. xterm loads on first use, so it stays out of the main bundle.
 *
 * A view on show draws on the graphics chip, where there is one. A hidden one draws as text: Chrome keeps 16 drawings on
 * the chip and drops the oldest.
 */
export function XtermView({
  path,
  interactive = false,
  hidden = false,
  onMessage,
  onLink,
  onTitle,
  onFindResults,
  onSocket,
  socketRef,
  controlRef,
  className = '',
}: {
  path: string;
  interactive?: boolean;
  hidden?: boolean;
  onMessage?: (message: unknown) => void;
  onLink?: (link: TerminalLink) => void;
  /** The title the program set (OSC 0 or 2), as a shell's prompt does. */
  onTitle?: (title: string) => void;
  onFindResults?: (results: FindResults) => void;
  /** The socket opened, brought its first output, or closed while the view was on the page. */
  onSocket?: (state: 'open' | 'output' | 'closed') => void;
  socketRef?: MutableRefObject<WebSocket | null>;
  controlRef?: MutableRefObject<TerminalControl | null>;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ onMessage, onLink, onTitle, onFindResults, onSocket });
  latest.current = { onMessage, onLink, onTitle, onFindResults, onSocket };
  const screen = useRef<{
    focus(): void;
    fit(): void;
    /** Draws on the graphics chip while on show, as text while hidden. */
    show(shown: boolean): void;
    restyle(zoom: number, look: TerminalLook): void;
  } | null>(null);
  const hiddenNow = useRef(hidden);
  hiddenNow.current = hidden;
  // xterm reads the pointer in window pixels and its cells in its own: it is drawn unzoomed, with the display size in
  // its font instead, so a click and a selection land on the cell under the pointer.
  const zoom = DISPLAY_ZOOM[useUi((state) => state.displaySize)];
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  // The terminal font and colours from Settings › Appearance; the size is at Large, and the display size scales it.
  const look = useTerminalLook();
  const lookNow = useRef(look);
  lookNow.current = look;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the socket belongs to the path; the refs are refs
  useEffect(() => {
    const node = host.current;
    if (!node || sessionToken() === null) return;
    let disposed = false;
    let dispose = () => {};
    let socket: WebSocket | null = null;
    const url = `${socketUrl(path)}${interactive ? '' : '?observe'}`;
    // Output that arrives before xterm has loaded waits here; a clear meanwhile drops it.
    const early: string[] = [];
    let write = (data: string): void => void early.push(data);
    let wipe = (): void => void early.splice(0);
    let printed = false;

    void (async () => {
      const credential = sessionToken();
      const [{ Terminal }, { FitAddon }, { SearchAddon }, webgl] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/addon-search'),
        hasGraphicsChip() ? import('@xterm/addon-webgl') : null,
      ]);
      if (disposed || credential === null) return;
      const ws = new WebSocket(url, [WS_PROTOCOL, credential]);
      socket = ws;
      if (socketRef) socketRef.current = ws;
      ws.addEventListener('open', () => latest.current.onSocket?.('open'));
      ws.addEventListener('close', () => {
        if (!disposed) latest.current.onSocket?.('closed');
      });
      ws.addEventListener('message', (event) => {
        const message: unknown = JSON.parse(String(event.data));
        const read = readMessage(message);
        if (read === null) latest.current.onMessage?.(message);
        else if (read === 'clear') wipe();
        else {
          if (!printed) latest.current.onSocket?.('output');
          printed = true;
          write(read.output);
        }
      });
      const terminal = new Terminal({
        convertEol: true,
        fontSize: lookNow.current.fontSize * zoomNow.current,
        fontFamily: lookNow.current.fontFamily,
        disableStdin: !interactive,
        cursorBlink: interactive,
        scrollback: SCROLLBACK_LINES,
        // Find's marks are decorations.
        allowProposedApi: true,
        theme: lookNow.current.colors ?? { background: TERMINAL_BG },
      });
      const fit = new FitAddon();
      const search = new SearchAddon();
      terminal.loadAddon(fit);
      terminal.loadAddon(search);
      terminal.open(node);
      // xterm 6 paints its screen on another element and leaves this one black behind it, below the last whole row.
      // Cleared at once: the app's theme fade would show the black strip for a moment.
      const viewport = node.querySelector<HTMLElement>('.xterm-viewport');
      if (viewport) {
        viewport.style.transition = 'none';
        viewport.style.backgroundColor = 'transparent';
      }
      // Copy and paste first, then the console's terminal shortcuts (Find, split, close…): xterm would send Ctrl+F and
      // the rest to the shell as control characters off macOS.
      terminal.attachCustomKeyEventHandler((event) => {
        if (event.type !== 'keydown') return true;
        const clip = clipboardKey(event, terminal.hasSelection());
        if (clip === 'copy') {
          event.preventDefault();
          void copyText(terminal.getSelection()).catch(() => {});
          if (!event.shiftKey) terminal.clearSelection();
          return false;
        }
        if (clip === 'paste') {
          // Read here: only some browsers paste on Ctrl+Shift+V by themselves.
          event.preventDefault();
          // A browser that refuses the read pastes nothing; the terminal menu's Paste says why.
          void navigator.clipboard.readText().then(
            (text) => {
              if (interactive) terminal.paste(text);
            },
            () => {},
          );
          return false;
        }
        return !dispatchPress(event);
      });
      let onChip: ITerminalAddon | null = null;
      const show = (shown: boolean) => {
        if (!shown) {
          // xterm draws as text again once the addon is gone.
          onChip?.dispose();
          onChip = null;
        } else if (webgl && !onChip) {
          const addon = new webgl.WebglAddon();
          // The chip was reset, or the browser dropped this drawing: text, until the view is next shown.
          addon.onContextLoss(() => show(false));
          try {
            terminal.loadAddon(addon);
            onChip = addon;
          } catch {
            addon.dispose();
          }
        }
      };
      show(!hiddenNow.current);
      fit.fit();
      // The chip keeps each letter as first drawn, so one drawn before its font arrived is drawn again.
      const drawAgain = () => terminal.clearTextureAtlas();
      document.fonts.addEventListener('loadingdone', drawAgain);
      const send = (message: object) => {
        if (interactive && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
      };
      const sendSize = () => send({ type: 'resize', cols: terminal.cols, rows: terminal.rows });
      screen.current = {
        focus: () => terminal.focus(),
        fit: () => fit.fit(),
        show,
        restyle: (next, style) => {
          terminal.options.fontSize = style.fontSize * next;
          terminal.options.fontFamily = style.fontFamily;
          terminal.options.theme = style.colors ?? { background: TERMINAL_BG };
          fit.fit();
        },
      };
      const sized = terminal.onResize(sendSize);
      ws.addEventListener('open', sendSize);
      if (ws.readyState === WebSocket.OPEN) sendSize();
      // The terminal fills its box, and the program redraws at the new size whenever the box changes, or the cells do:
      // the chip draws them in whole pixels, so their size follows the screen's density. A hidden one fits when shown.
      const resized = new ResizeObserver(() => {
        if (hiddenNow.current) return;
        const cols = terminal.cols;
        const range = terminal.getSelectionPosition();
        fit.fit();
        // xterm drops the selection when its rows change, as when the find bar opens: find steps on from it.
        if (range && terminal.cols === cols && !terminal.hasSelection() && range.start.y === range.end.y)
          terminal.select(range.start.x, range.start.y, range.end.x - range.start.x);
      });
      resized.observe(node);
      const cells = node.querySelector('.xterm-screen');
      if (cells) resized.observe(cells);
      // Chunks that arrive within a frame are written together.
      let queued: string[] = [];
      let frame = 0;
      const flush = () => {
        frame = 0;
        terminal.write(queued.join(''));
        queued = [];
      };
      write = (data) => {
        queued.push(data);
        if (frame === 0) frame = requestAnimationFrame(flush);
      };
      wipe = () => {
        queued = [];
        terminal.clear();
      };
      for (const data of early) write(data);
      early.length = 0;
      const typed = interactive ? terminal.onData((data) => send({ type: 'input', data })) : null;
      const titled = terminal.onTitleChange((title) => latest.current.onTitle?.(title));
      const counted = search.onDidChangeResults(({ resultIndex, resultCount }) =>
        latest.current.onFindResults?.({ index: resultIndex + 1, count: resultCount }),
      );
      const linked = terminal.registerLinkProvider({
        provideLinks: (row, callback) => {
          const open = latest.current.onLink;
          callback(open ? linksOn(terminal, row, open, node) : undefined);
        },
      });
      if (controlRef) {
        controlRef.current = {
          selection: () => {
            const range = terminal.getSelectionPosition();
            const text = terminal.getSelection();
            if (!range || text.trim() === '') return null;
            return { text, from: range.start.y + 1, to: range.end.y + 1 };
          },
          selectAll: () => terminal.selectAll(),
          paste: (text) => {
            if (interactive) terminal.paste(text);
            terminal.focus();
          },
          clear: () => (interactive ? send({ type: 'clear' }) : wipe()),
          scrollToBottom: () => terminal.scrollToBottom(),
          find: (query, { backwards = false, caseSensitive = false, regex = false } = {}) => {
            if (query === '') {
              search.clearDecorations();
              terminal.clearSelection();
              latest.current.onFindResults?.({ index: 0, count: 0 });
              return;
            }
            const options = {
              caseSensitive,
              regex,
              decorations: {
                matchBackground: FIND_MATCH,
                activeMatchBackground: FIND_ACTIVE,
                matchOverviewRuler: FIND_MATCH,
                activeMatchColorOverviewRuler: FIND_ACTIVE,
              },
            };
            if (backwards) search.findPrevious(query, options);
            else search.findNext(query, options);
          },
          endFind: () => {
            search.clearDecorations();
            terminal.clearSelection();
          },
          focus: () => terminal.focus(),
        };
      }
      if (interactive && !hiddenNow.current) terminal.focus();
      dispose = () => {
        if (frame !== 0) cancelAnimationFrame(frame);
        typed?.dispose();
        titled.dispose();
        counted.dispose();
        linked.dispose();
        resized.disconnect();
        sized.dispose();
        document.fonts.removeEventListener('loadingdone', drawAgain);
        terminal.dispose();
        screen.current = null;
        if (controlRef) controlRef.current = null;
      };
    })();

    return () => {
      disposed = true;
      dispose();
      socket?.close();
      if (socketRef) socketRef.current = null;
    };
  }, [path, interactive]);

  // A new display size, font or theme redraws the text.
  useEffect(() => {
    screen.current?.restyle(zoom, look);
  }, [zoom, look]);

  // A view shown again takes the keyboard and the size its box has now.
  useEffect(() => {
    screen.current?.show(!hidden);
    if (hidden) return;
    screen.current?.fit();
    if (interactive) screen.current?.focus();
  }, [hidden, interactive]);

  return (
    <div
      ref={host}
      className={`overflow-hidden ${hidden ? 'pointer-events-none invisible' : ''} ${className}`}
      style={{ background: look.colors?.background ?? TERMINAL_BG, ...(zoom === 1 ? {} : { zoom: 1 / zoom }) }}
    />
  );
}
