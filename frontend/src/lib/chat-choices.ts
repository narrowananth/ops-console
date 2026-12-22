/**
 * Settings › Chat choices as rules, apart from where this browser keeps them (`composer-settings.ts`), so the
 * transcript model and its tests read them without a page.
 */

/** What Enter does in the composer (t3code's `sendShortcut`). */
export enum SendShortcut {
  /** Enter sends; Shift+Enter adds a line. */
  Enter = 'enter',
  /** Enter sends a one-line message; once it has two lines Enter adds a line and mod+Enter sends. */
  ModEnterMultiline = 'mod-enter-multiline',
  /** Enter adds a line; mod+Enter sends. */
  ModEnter = 'mod-enter',
}

/** Which tool steps the conversation shows (t3code's `toolCallVisibility`). Approvals, questions and errors always show. */
export enum ToolCallVisibility {
  ShowAll = 'all',
  /** A step that failed still shows. */
  HideSuccessful = 'hide-successful',
  HideAll = 'hide-all',
  /** Only the agent's last message of each turn, with the operator's messages. */
  Zen = 'zen',
}

/** How an agent's reply draws while it streams (t3code's `responseStreamingMode`, plus Live, which it had before). */
export enum ResponseStreaming {
  /** Each word as it arrives. */
  Live = 'live',
  /** Each paragraph or code block once it is complete. */
  Paragraph = 'paragraph',
  /** The reply once the turn ends. */
  Turn = 'turn',
}

/**
 * What a key in the composer does under the Send shortcut: send, add a line, or nothing the composer handles (a
 * keybinding takes it). `mod` is Cmd on macOS and Ctrl elsewhere.
 */
export function enterAction(
  shortcut: SendShortcut,
  text: string,
  keys: { mod: boolean; shift: boolean; other: boolean },
): 'send' | 'line' | 'pass' {
  if (keys.other) return 'pass';
  if (keys.mod) return shortcut === SendShortcut.Enter || keys.shift ? 'pass' : 'send';
  if (keys.shift) return 'line';
  if (shortcut === SendShortcut.Enter) return 'send';
  if (shortcut === SendShortcut.ModEnterMultiline) return text.includes('\n') ? 'line' : 'send';
  return 'line';
}

/**
 * The part of a streaming reply Response streaming shows: all of it live, up to its last finished paragraph or code
 * block by paragraph, nothing until the turn ends by turn.
 */
export function streamedText(text: string, mode: ResponseStreaming): string {
  if (mode === ResponseStreaming.Live) return text;
  if (mode === ResponseStreaming.Turn) return '';
  let shown = 0;
  let fenced = false;
  let at = 0;
  for (const line of text.split('\n')) {
    const end = at + line.length + 1;
    // The last line has no newline after it yet: it is still arriving.
    if (end > text.length) break;
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      if (!fenced) shown = end;
    } else if (!fenced && line.trim() === '' && at > 0) shown = end;
    at = end;
  }
  return text.slice(0, shown).trimEnd();
}
