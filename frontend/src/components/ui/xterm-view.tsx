import { WS_PROTOCOL } from '@ops-console/shared';
import '@xterm/xterm/css/xterm.css';
import type { ILink, Terminal } from '@xterm/xterm';
import { type MutableRefObject, useEffect, useRef } from 'react';
import { DISPLAY_ZOOM, type TerminalLook, useUi } from '../../app/ui-store';
import { isMacPlatform } from '../../keybindings/match';
import { sessionToken, socketCredential } from '../../lib/session';
import { findLinks, type TerminalLink } from './terminal-links';

const TERMINAL_BG = '#0f0e0e';
const LIGHT_BG = '#fbfaf9';
const LIGHT = {
  background: LIGHT_BG,
  foreground: '#1f1d1c',
  cursor: '#1f1d1c',
  cursorAccent: LIGHT_BG,
  selectionBackground: '#cfd8e8',
};
/** Find's marks: xterm takes `#RRGGBB` only, so these cannot be theme variables. */
const FIND_MATCH = '#5c4a1e';
const FIND_ACTIVE = '#b5651d';

const SCROLLBACK_LINES = 5000;

/** The font stack for the family the operator picked, falling back to the machine's monospace. */
const fontStack = (family: string) => `"${family.replace(/"/g, '')}", ui-monospace, monospace`;

/** The colours xterm draws in: dark, or light when the look follows the console and the console is light. */
const colours = (light: boolean) => (light ? LIGHT : { background: TERMINAL_BG });

/** Waits for the font to load, so xterm measures its cells in it; a family the machine lacks resolves at once. */
const fontReady = (look: TerminalLook) =>
  document.fonts.load(`${look.size}px ${fontStack(look.family)}`).then(
    () => undefined,
    () => undefined,
  );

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
  /** Asks the daemon to clear: every viewer clears, and the kept output goes. */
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
 */
export function XtermView({
  path,
  interactive = false,
  hidden = false,
  onMessage,
  onLink,
  onTitle,
  onFindResults,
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
  socketRef?: MutableRefObject<WebSocket | null>;
  controlRef?: MutableRefObject<TerminalControl | null>;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ onMessage, onLink, onTitle, onFindResults });
  latest.current = { onMessage, onLink, onTitle, onFindResults };
  const screen = useRef<{
    focus(): void;
    fit(): void;
    restyle(look: TerminalLook, zoom: number, light: boolean): void;
  } | null>(null);
  const hiddenNow = useRef(hidden);
  hiddenNow.current = hidden;
  // xterm reads the pointer in window pixels and its cells in its own: it is drawn unzoomed, with the display size in
  // its font instead, so a click and a selection land on the cell under the pointer.
  const zoom = DISPLAY_ZOOM[useUi((state) => state.displaySize)];
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  // The font is the operator's, at Large; Medium and Small draw it smaller, as the rest of the console.
  const look = useUi((state) => state.terminal);
  const consoleTheme = useUi((state) => state.theme);
  const light = look.theme === 'console' && consoleTheme === 'light';
  const styleNow = useRef({ look, light });
  styleNow.current = { look, light };

  // biome-ignore lint/correctness/useExhaustiveDependencies: the socket belongs to the path; the refs are refs
  useEffect(() => {
    const node = host.current;
    if (!node || sessionToken() === null) return;
    let disposed = false;
    let dispose = () => {};
    let socket: WebSocket | null = null;
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${scheme}://${window.location.host}${path}${interactive ? '' : '?observe'}`;
    // Output that arrives before xterm has loaded waits here; a clear meanwhile drops it.
    const early: string[] = [];
    let write = (data: string): void => void early.push(data);
    let wipe = (): void => void early.splice(0);

    void (async () => {
      const [credential, { Terminal }, { FitAddon }, { SearchAddon }] = await Promise.all([
        socketCredential(),
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/addon-search'),
        fontReady(styleNow.current.look),
      ]);
      if (disposed || credential === null) return;
      const ws = new WebSocket(url, [WS_PROTOCOL, credential]);
      socket = ws;
      if (socketRef) socketRef.current = ws;
      ws.addEventListener('message', (event) => {
        const message: unknown = JSON.parse(String(event.data));
        const read = readMessage(message);
        if (read === null) latest.current.onMessage?.(message);
        else if (read === 'clear') wipe();
        else write(read.output);
      });
      const terminal = new Terminal({
        convertEol: true,
        fontSize: styleNow.current.look.size * zoomNow.current,
        fontFamily: fontStack(styleNow.current.look.family),
        disableStdin: !interactive,
        cursorBlink: interactive,
        scrollback: SCROLLBACK_LINES,
        // Find's marks are decorations.
        allowProposedApi: true,
        theme: colours(styleNow.current.light),
      });
      const fit = new FitAddon();
      const search = new SearchAddon();
      terminal.loadAddon(fit);
      terminal.loadAddon(search);
      terminal.open(node);
      fit.fit();
      const send = (message: object) => {
        if (interactive && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
      };
      const sendSize = () => send({ type: 'resize', cols: terminal.cols, rows: terminal.rows });
      screen.current = {
        focus: () => terminal.focus(),
        fit: () => fit.fit(),
        restyle: (next, scale, lightNow) => {
          terminal.options.theme = colours(lightNow);
          void fontReady(next).then(() => {
            if (disposed) return;
            const before = `${terminal.cols}x${terminal.rows}`;
            terminal.options.fontFamily = fontStack(next.family);
            terminal.options.fontSize = next.size * scale;
            fit.fit();
            if (`${terminal.cols}x${terminal.rows}` !== before) sendSize();
          });
        },
      };
      ws.addEventListener('open', sendSize);
      if (ws.readyState === WebSocket.OPEN) sendSize();
      // The terminal fills its box, and the program redraws at the new size whenever the box changes.
      const resized = new ResizeObserver(() => {
        const before = `${terminal.cols}x${terminal.rows}`;
        fit.fit();
        if (`${terminal.cols}x${terminal.rows}` !== before) sendSize();
      });
      resized.observe(node);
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
          clear: () => send({ type: 'clear' }),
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

  // A new display size, font or colour redraws the text in it.
  useEffect(() => {
    screen.current?.restyle(look, zoom, light);
  }, [look, zoom, light]);

  // A view shown again takes the keyboard and the size its box has now.
  useEffect(() => {
    if (hidden) return;
    screen.current?.fit();
    if (interactive) screen.current?.focus();
  }, [hidden, interactive]);

  return (
    <div
      ref={host}
      className={`overflow-hidden ${hidden ? 'pointer-events-none invisible' : ''} ${className}`}
      style={{ background: light ? LIGHT_BG : TERMINAL_BG, ...(zoom === 1 ? {} : { zoom: 1 / zoom }) }}
    />
  );
}
