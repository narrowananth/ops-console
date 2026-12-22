import { z } from 'zod';

/** `session.jump.1` … `session.jump.9`: the first nine Sessions of the Sessions inbox, in its order. */
export const SESSION_JUMP_COMMANDS = [
  'session.jump.1',
  'session.jump.2',
  'session.jump.3',
  'session.jump.4',
  'session.jump.5',
  'session.jump.6',
  'session.jump.7',
  'session.jump.8',
  'session.jump.9',
] as const;

/** `modelPicker.jump.1` … `modelPicker.jump.9`: the first nine models the open model picker lists. */
export const MODEL_PICKER_JUMP_COMMANDS = [
  'modelPicker.jump.1',
  'modelPicker.jump.2',
  'modelPicker.jump.3',
  'modelPicker.jump.4',
  'modelPicker.jump.5',
  'modelPicker.jump.6',
  'modelPicker.jump.7',
  'modelPicker.jump.8',
  'modelPicker.jump.9',
] as const;

/** The Usage page's three views (docs/specs/cli-and-keys.md). */
export const USAGE_VIEW_COMMANDS = ['usage.cost', 'usage.tokens', 'usage.limits'] as const;

/** The Usage page's ranges by key: Today, 7, 30 and 90 days. */
export const USAGE_PERIOD_COMMANDS = [
  'usage.period.day',
  'usage.period.week',
  'usage.period.month',
  'usage.period.quarter',
] as const;

/** The commands a keybinding can run. The browser registers a handler for each where it applies. */
export const KEYBINDING_COMMANDS = [
  'workspace.focusNext',
  'workspace.focusPrevious',
  'sidebar.toggle',
  'navigation.back',
  'navigation.forward',
  'terminal.toggle',
  'terminal.new',
  'terminal.split',
  'terminal.splitVertical',
  'terminal.find',
  'terminal.clear',
  'terminal.close',
  'terminal.next',
  'terminal.previous',
  'rightPanel.toggle',
  'rightPanel.new',
  'rightPanel.close',
  'rightPanel.toggleMaximized',
  'sessionPanel.toggle',
  'view.reopenClosed',
  'diff.toggle',
  'browser.toggle',
  'browser.refresh',
  'browser.focusUrl',
  'browser.zoomIn',
  'browser.zoomOut',
  'browser.resetZoom',
  'browser.find',
  'usage.open',
  'issues.open',
  ...USAGE_VIEW_COMMANDS,
  ...USAGE_PERIOD_COMMANDS,
  'theme.select',
  'appearance.cycle',
  'themeEditor.toggle',
  'composer.stash',
  'chat.citeSelection',
  'composer.sendAlternate',
  'composer.sendAndNewSession',
  'composer.sendAndNextSession',
  'composer.sendBackground',
  'composer.workspace',
  'composer.previousWorktree',
  'composer.effort',
  'composer.increaseEffort',
  'composer.decreaseEffort',
  'composer.mode',
  'composer.branch',
  'composer.cleanTranscript',
  'composer.host',
  'composer.cycleHost',
  'modelPicker.toggle',
  'modelPicker.previousProvider',
  'modelPicker.nextProvider',
  ...MODEL_PICKER_JUMP_COMMANDS,
  'session.new',
  'session.newWithoutRepo',
  'session.newInRepo',
  'session.importHistory',
  'todos.toggle',
  'session.find',
  'session.stop',
  'session.steerQueuedMessage',
  'session.editQueuedMessage',
  'session.previous',
  'session.next',
  'session.recent.next',
  'session.recent.previous',
  'session.previousTurn',
  'session.nextTurn',
  'session.copyReference',
  'session.settle',
  'session.pin',
  'session.popOut',
  'session.undo',
  'session.restartAgent',
  'session.regenerateTitle',
  'session.toggleRead',
  ...SESSION_JUMP_COMMANDS,
  'pullRequest.copyNumber',
  'editor.openFavorite',
  'commandPalette.toggle',
  'filePicker.toggle',
  'projectSearch.toggle',
  'settings.search',
] as const;
export type FixedKeybindingCommand = (typeof KEYBINDING_COMMANDS)[number];

/** Runs an Action of the Session's Repo by its id (docs/specs/repo-project-file.md), as t3code's `script.<id>.run`. */
export type ScriptRunCommand = `script.${string}.run`;

export type KeybindingCommand = FixedKeybindingCommand | ScriptRunCommand;

/** An Action's id is at most 24 lowercase letters, digits and dashes, starting with a letter or digit. */
export const SCRIPT_RUN_COMMAND = /^script\.([a-z0-9][a-z0-9-]{0,23})\.run$/;

export const isScriptRunCommand = (command: string): command is ScriptRunCommand => SCRIPT_RUN_COMMAND.test(command);

export const scriptRunCommand = (actionId: string): ScriptRunCommand => `script.${actionId}.run`;

/** The Action id a `script.<id>.run` command names; null for any other command. */
export const actionIdOfCommand = (command: string): string | null => SCRIPT_RUN_COMMAND.exec(command)?.[1] ?? null;

const jumpLabels = <C extends string>(commands: readonly C[], what: string) =>
  Object.fromEntries(commands.map((command, index) => [command, `${what} ${index + 1}`])) as Record<C, string>;

/** What each command does, as Settings › Keybindings names it. */
export const KEYBINDING_COMMAND_LABELS: Record<FixedKeybindingCommand, string> = {
  'workspace.focusNext': 'Focus next area',
  'workspace.focusPrevious': 'Focus previous area',
  'sidebar.toggle': 'Toggle sidebar',
  'navigation.back': 'Go back',
  'navigation.forward': 'Go forward',
  'terminal.toggle': 'Toggle terminals',
  'terminal.new': 'New terminal',
  'terminal.split': 'Split terminal right',
  'terminal.splitVertical': 'Split terminal down',
  'terminal.find': 'Find in the terminal',
  'terminal.clear': 'Clear the terminal',
  'terminal.close': 'Close terminal',
  'terminal.next': 'Next terminal',
  'terminal.previous': 'Previous terminal',
  'rightPanel.toggle': 'Toggle right panel',
  'rightPanel.new': 'New browser tab',
  'rightPanel.close': 'Close the browser tab or right panel',
  'rightPanel.toggleMaximized': 'Widen the right panel over the conversation, or back',
  'sessionPanel.toggle': 'Toggle Session panel',
  'view.reopenClosed': 'Reopen the last closed tab or panel',
  'diff.toggle': 'Toggle diff',
  'browser.toggle': 'Toggle Browser panel',
  'browser.refresh': 'Reload the browser tab',
  'browser.focusUrl': 'Focus the address bar',
  'browser.zoomIn': 'Zoom in on the browser page',
  'browser.zoomOut': 'Zoom out of the browser page',
  'browser.resetZoom': 'Reset the browser page zoom',
  'browser.find': 'Find in the browser page',
  'usage.open': 'Open Usage',
  'issues.open': 'Open Issues',
  'usage.cost': 'Usage: show cost',
  'usage.tokens': 'Usage: show tokens',
  'usage.limits': 'Usage: show limits',
  'usage.period.day': 'Usage: today',
  'usage.period.week': 'Usage: last 7 days',
  'usage.period.month': 'Usage: last 30 days',
  'usage.period.quarter': 'Usage: last 90 days',
  'theme.select': 'Change theme',
  'appearance.cycle': 'Cycle System, Light and Dark',
  'themeEditor.toggle': 'Toggle theme editor',
  'composer.stash': 'Stash or restore the draft',
  'chat.citeSelection': 'Cite the text selected in a reply',
  'composer.sendAlternate': 'Send the other way: Steer or Queue',
  'composer.sendAndNewSession': 'Send and start a new Session',
  'composer.sendAndNextSession': 'Send and go to the next Session',
  'composer.sendBackground': 'Start in background: send and open New Session in the same Repo',
  'composer.workspace': 'Pick the workspace: Session worktree or Repo folder',
  'composer.previousWorktree': 'New Session: use the previous branch',
  'composer.effort': 'Pick effort',
  'composer.increaseEffort': 'Raise effort',
  'composer.decreaseEffort': 'Lower effort',
  'composer.mode': 'Pick access mode',
  'composer.branch': 'Pick branch',
  'composer.cleanTranscript': 'Clean up the dictated text in the composer',
  'composer.host': 'Switch environment',
  'composer.cycleHost': 'Show the next environment',
  'modelPicker.toggle': 'Pick model',
  'modelPicker.previousProvider': 'Model picker: previous agent',
  'modelPicker.nextProvider': 'Model picker: next agent',
  ...jumpLabels(MODEL_PICKER_JUMP_COMMANDS, 'Model picker: model'),
  'session.new': 'New Session',
  'session.newWithoutRepo': 'New Session with no Repo',
  'session.newInRepo': "New Session in this Session's Repo",
  'session.importHistory': 'Import a Claude Code or Codex conversation',
  'todos.toggle': "Show or hide the agent's todo list",
  'session.find': 'Find in the Session',
  'session.stop': 'Stop the agent',
  'session.steerQueuedMessage': 'Send the first queued message now',
  'session.editQueuedMessage': 'Edit the last queued message',
  'session.previous': 'Previous Session',
  'session.next': 'Next Session',
  'session.recent.next': 'Recent Sessions: next',
  'session.recent.previous': 'Recent Sessions: previous',
  'session.previousTurn': 'Previous prompt',
  'session.nextTurn': 'Next prompt',
  'session.copyReference': 'Copy the pull request or Session link',
  'session.settle': 'Settle or unsettle the Session',
  'session.pin': 'Pin or unpin the Session',
  'session.popOut': 'Open the Session in a window',
  'session.undo': 'Undo the last Session action',
  'session.restartAgent': 'Restart agent session',
  'session.regenerateTitle': 'Regenerate the Session title',
  'session.toggleRead': 'Mark the Session read or unread',
  ...jumpLabels(SESSION_JUMP_COMMANDS, 'Go to Session'),
  'pullRequest.copyNumber': 'Copy the pull request number',
  'editor.openFavorite': 'Open the Session in your editor',
  'commandPalette.toggle': 'Open or close the command palette',
  'filePicker.toggle': 'Go to a file',
  'projectSearch.toggle': "Search the Repo's files",
  'settings.search': 'Search settings',
};

/** What a command does, as Settings › Keybindings names it; an Action's command names its id. */
export function keybindingCommandLabel(command: KeybindingCommand): string {
  const actionId = actionIdOfCommand(command);
  return actionId === null
    ? KEYBINDING_COMMAND_LABELS[command as FixedKeybindingCommand]
    : `Run the ${actionId} Action`;
}

/** The conditions a `when` clause can name. Any other name is false. */
export const KEYBINDING_WHEN_VARIABLES = [
  'terminalFocus',
  'terminalOpen',
  'previewFocus',
  'previewOpen',
  'rightPanelOpen',
  'modelPickerOpen',
  'usagePageOpen',
  'settingsPageOpen',
  'composerFocus',
  'turnRunning',
  'composerEmpty',
  'sessionUnstarted',
  'editableFocus',
  'isMac',
  'isWeb',
  'isDesktop',
  'true',
  'false',
] as const;

export const MAX_KEYBINDINGS_COUNT = 256;
export const MAX_WHEN_EXPRESSION_DEPTH = 64;
const MAX_KEYBINDING_KEY_LENGTH = 64;
const MAX_KEYBINDING_WHEN_LENGTH = 256;

/** The file in the data folder that holds the operator's rules. */
export const KEYBINDINGS_FILE = 'keybindings.json';

export const keybindingRuleSchema = z.object({
  key: z.string().trim().min(1).max(MAX_KEYBINDING_KEY_LENGTH),
  command: z.union([
    z.enum(KEYBINDING_COMMANDS),
    z.custom<ScriptRunCommand>(
      (value) => typeof value === 'string' && isScriptRunCommand(value),
      'a command the console has, or script.<action id>.run',
    ),
  ]),
  when: z.string().trim().min(1).max(MAX_KEYBINDING_WHEN_LENGTH).optional(),
});
export type KeybindingRule = z.infer<typeof keybindingRuleSchema>;

export type KeybindingShortcut = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** Cmd on macOS, Ctrl elsewhere. */
  modKey: boolean;
};

export type KeybindingWhenNode =
  | { type: 'identifier'; name: string }
  | { type: 'not'; node: KeybindingWhenNode }
  | { type: 'and'; left: KeybindingWhenNode; right: KeybindingWhenNode }
  | { type: 'or'; left: KeybindingWhenNode; right: KeybindingWhenNode };

export type ResolvedKeybindingRule = {
  command: KeybindingCommand;
  shortcut: KeybindingShortcut;
  whenAst?: KeybindingWhenNode;
};

/**
 * t3code's default rules (`packages/shared/src/keybindings.ts`) for every command Ops Console has, in its order. A
 * command with no rule here (recent Sessions, previous and next prompt, open in a window) is unassigned
 * until the operator gives it a shortcut.
 */
export const DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  // Inside a terminal the handler leaves Ctrl+B to it, so tmux keeps its prefix; Cmd+B still works on macOS.
  { key: 'mod+b', command: 'sidebar.toggle' },
  { key: 'f6', command: 'workspace.focusNext' },
  { key: 'shift+f6', command: 'workspace.focusPrevious' },
  // Some browsers keep plain F6 for their own toolbars; mod+F6 reaches the page in all of them.
  { key: 'mod+f6', command: 'workspace.focusNext' },
  { key: 'mod+shift+f6', command: 'workspace.focusPrevious' },
  { key: 'mod+[', command: 'navigation.back', when: '!terminalFocus' },
  { key: 'mod+]', command: 'navigation.forward', when: '!terminalFocus' },
  { key: 'mod+j', command: 'terminal.toggle' },
  { key: 'mod+alt+b', command: 'rightPanel.toggle' },
  { key: 'mod+alt+e', command: 'rightPanel.toggleMaximized' },
  { key: 'mod+shift+b', command: 'sessionPanel.toggle', when: '!terminalFocus' },
  { key: 'mod+t', command: 'rightPanel.new', when: 'rightPanelOpen && !terminalFocus' },
  { key: 'mod+d', command: 'terminal.split', when: 'terminalFocus' },
  { key: 'mod+shift+d', command: 'terminal.splitVertical', when: 'terminalFocus' },
  { key: 'mod+f', command: 'terminal.find', when: 'terminalFocus' },
  // Off a Mac, Ctrl+K is the shell's own kill-line.
  { key: 'cmd+k', command: 'terminal.clear', when: 'terminalFocus && isMac' },
  { key: 'mod+n', command: 'terminal.new', when: 'terminalFocus' },
  { key: 'mod+w', command: 'terminal.close', when: 'terminalFocus' },
  { key: 'ctrl+alt+[', command: 'terminal.previous', when: 'terminalFocus && !isMac' },
  { key: 'ctrl+alt+]', command: 'terminal.next', when: 'terminalFocus && !isMac' },
  // A browser keeps mod+W and mod+Shift+T for its own tabs; the desktop app hands them to the page.
  { key: 'mod+w', command: 'rightPanel.close', when: '!terminalFocus' },
  { key: 'mod+shift+t', command: 'view.reopenClosed' },
  { key: 'mod+d', command: 'diff.toggle', when: '!terminalFocus' },
  { key: 'mod+shift+j', command: 'browser.toggle' },
  { key: 'mod+r', command: 'browser.refresh', when: 'previewFocus' },
  { key: 'mod+l', command: 'browser.focusUrl', when: 'previewFocus' },
  { key: 'mod+=', command: 'browser.zoomIn', when: 'previewFocus' },
  { key: 'mod++', command: 'browser.zoomIn', when: 'previewFocus' },
  { key: 'mod+-', command: 'browser.zoomOut', when: 'previewFocus' },
  { key: 'mod+0', command: 'browser.resetZoom', when: 'previewFocus' },
  { key: 'mod+f', command: 'browser.find', when: 'previewFocus' },
  { key: 'mod+k', command: 'commandPalette.toggle', when: '!terminalFocus' },
  { key: 'mod+p', command: 'filePicker.toggle', when: '!terminalFocus' },
  { key: 'mod+shift+f', command: 'projectSearch.toggle', when: '!terminalFocus' },
  { key: 'mod+u', command: 'usage.open', when: '!terminalFocus' },
  { key: 'mod+shift+y', command: 'issues.open', when: '!terminalFocus' },
  { key: 'mod+alt+a', command: 'theme.select', when: '!terminalFocus' },
  { key: 'mod+alt+shift+a', command: 'appearance.cycle', when: '!terminalFocus' },
  { key: 'mod+alt+shift+t', command: 'themeEditor.toggle' },
  { key: 'mod+s', command: 'composer.stash', when: '!terminalFocus' },
  {
    key: 'escape',
    command: 'session.stop',
    when: '!terminalFocus && !previewFocus && (!editableFocus || (composerFocus && composerEmpty))',
  },
  { key: 'mod+shift+enter', command: 'session.steerQueuedMessage', when: '!terminalFocus' },
  { key: 'alt+arrowup', command: 'session.editQueuedMessage', when: 'composerFocus' },
  { key: 'mod+enter', command: 'composer.sendAlternate', when: 'composerFocus && turnRunning' },
  // A Session with no turn yet starts in the background: the next New Session opens in the same Repo.
  { key: 'mod+enter', command: 'composer.sendBackground', when: 'composerFocus && sessionUnstarted' },
  { key: 'mod+alt+enter', command: 'composer.sendBackground', when: 'composerFocus && sessionUnstarted' },
  { key: 'mod+alt+enter', command: 'composer.sendAndNewSession', when: 'composerFocus && !sessionUnstarted' },
  {
    key: 'mod+enter',
    command: 'composer.sendAndNextSession',
    when: 'composerFocus && !turnRunning && !sessionUnstarted',
  },
  {
    key: 'ctrl+enter',
    command: 'session.steerQueuedMessage',
    when: '!terminalFocus && (!editableFocus || composerFocus) && (isMac || !composerFocus || composerEmpty)',
  },
  { key: 'mod+n', command: 'session.new', when: '!terminalFocus' },
  { key: 'mod+shift+o', command: 'session.new', when: '!terminalFocus' },
  { key: 'mod+alt+n', command: 'session.newWithoutRepo', when: '!terminalFocus' },
  // On the Settings page, mod+F and / find a setting (t3code's settings search).
  { key: 'mod+f', command: 'settings.search', when: 'settingsPageOpen && !terminalFocus' },
  { key: '/', command: 'settings.search', when: 'settingsPageOpen && !editableFocus' },
  { key: 'mod+shift+n', command: 'session.newInRepo', when: '!terminalFocus' },
  { key: 'mod+shift+x', command: 'composer.workspace', when: '!terminalFocus' },
  { key: 'mod+shift+l', command: 'composer.previousWorktree', when: '!terminalFocus' },
  { key: 'mod+alt+t', command: 'todos.toggle', when: '!terminalFocus' },
  { key: 'mod+f', command: 'session.find', when: '!terminalFocus && !previewFocus' },
  { key: 'mod+shift+m', command: 'modelPicker.toggle', when: '!terminalFocus' },
  { key: 'mod+shift+e', command: 'composer.effort', when: '!terminalFocus' },
  {
    key: 'ctrl+shift+,',
    command: 'composer.decreaseEffort',
    when: '!terminalFocus && !previewFocus && (!editableFocus || composerFocus)',
  },
  {
    key: 'ctrl+shift+.',
    command: 'composer.increaseEffort',
    when: '!terminalFocus && !previewFocus && (!editableFocus || composerFocus)',
  },
  { key: 'mod+shift+a', command: 'composer.mode', when: '!terminalFocus' },
  { key: 'mod+shift+g', command: 'composer.branch', when: '!terminalFocus' },
  { key: 'mod+shift+h', command: 'composer.host', when: '!terminalFocus' },
  { key: 'mod+shift+k', command: 'pullRequest.copyNumber', when: '!terminalFocus' },
  { key: 'mod+shift+arrowup', command: 'modelPicker.previousProvider', when: 'modelPickerOpen' },
  { key: 'mod+shift+arrowdown', command: 'modelPicker.nextProvider', when: 'modelPickerOpen' },
  { key: 'mod+o', command: 'editor.openFavorite' },
  { key: 'mod+shift+[', command: 'session.previous' },
  { key: 'mod+shift+]', command: 'session.next' },
  { key: 'cmd+shift+[', command: 'terminal.previous', when: 'terminalFocus && isMac' },
  { key: 'cmd+shift+]', command: 'terminal.next', when: 'terminalFocus && isMac' },
  // Browsers keep Ctrl+Tab for their own tabs.
  { key: 'ctrl+tab', command: 'session.next', when: 'isDesktop' },
  { key: 'ctrl+shift+tab', command: 'session.previous', when: 'isDesktop' },
  { key: 'mod+shift+c', command: 'session.copyReference', when: '!terminalFocus' },
  { key: 'mod+shift+s', command: 'session.settle', when: '!terminalFocus' },
  { key: 'mod+shift+p', command: 'session.pin', when: '!terminalFocus' },
  // Only while the undo toast shows; a text field keeps its own undo.
  { key: 'mod+z', command: 'session.undo', when: '!terminalFocus && !editableFocus' },
  // Only on the Usage page, and never while typing: C, T and L pick the view.
  { key: 'c', command: 'usage.cost', when: 'usagePageOpen && !editableFocus' },
  { key: 't', command: 'usage.tokens', when: 'usagePageOpen && !editableFocus' },
  { key: 'l', command: 'usage.limits', when: 'usagePageOpen && !editableFocus' },
  { key: 'mod+shift+1', command: 'usage.period.day', when: 'usagePageOpen' },
  { key: 'mod+shift+2', command: 'usage.period.week', when: 'usagePageOpen' },
  // macOS keeps Cmd+Shift+3 and 4 for screenshots.
  { key: 'mod+shift+3', command: 'usage.period.month', when: 'usagePageOpen && !isMac' },
  { key: 'mod+shift+4', command: 'usage.period.quarter', when: 'usagePageOpen && !isMac' },
  { key: 'mod+alt+3', command: 'usage.period.month', when: 'usagePageOpen && isMac' },
  { key: 'mod+alt+4', command: 'usage.period.quarter', when: 'usagePageOpen && isMac' },
  // A browser keeps mod+1 to mod+9 for its tabs: remove `isDesktop` to jump on the web too.
  ...SESSION_JUMP_COMMANDS.map((command, index) => ({
    key: `mod+${index + 1}`,
    command,
    when: '!modelPickerOpen && isDesktop',
  })),
  ...MODEL_PICKER_JUMP_COMMANDS.map((command, index) => ({
    key: `mod+${index + 1}`,
    command,
    when: 'modelPickerOpen && isDesktop',
  })),
];

function normalizeKeyToken(token: string): string {
  if (token === 'space') return ' ';
  if (token === 'esc') return 'escape';
  return token;
}

/** `mod+shift+k` into its key and modifiers; null when it names no key, two keys, or an empty part. */
export function parseKeybindingShortcut(value: string): KeybindingShortcut | null {
  const tokens = value
    .toLowerCase()
    .split('+')
    .map((token) => token.trim());
  let trailingEmpty = 0;
  while (tokens[tokens.length - 1] === '') {
    trailingEmpty += 1;
    tokens.pop();
  }
  // `mod++` is mod and the + key.
  if (trailingEmpty === 2) tokens.push('+');
  else if (trailingEmpty !== 0) return null;
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) return null;

  let key: string | null = null;
  const shortcut = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, modKey: false };
  for (const token of tokens) {
    switch (token) {
      case 'cmd':
      case 'meta':
        shortcut.metaKey = true;
        break;
      case 'ctrl':
      case 'control':
        shortcut.ctrlKey = true;
        break;
      case 'shift':
        shortcut.shiftKey = true;
        break;
      case 'alt':
      case 'option':
        shortcut.altKey = true;
        break;
      case 'mod':
        shortcut.modKey = true;
        break;
      default:
        if (key !== null || /\s/.test(token)) return null;
        key = normalizeKeyToken(token);
    }
  }
  return key === null ? null : { key, ...shortcut };
}

type WhenToken = { type: 'identifier'; value: string } | { type: 'not' | 'and' | 'or' | 'lparen' | 'rparen' };

function tokenizeWhen(expression: string): WhenToken[] | null {
  const tokens: WhenToken[] = [];
  let index = 0;
  while (index < expression.length) {
    const current = expression[index] ?? '';
    if (/\s/.test(current)) {
      index += 1;
    } else if (expression.startsWith('&&', index)) {
      tokens.push({ type: 'and' });
      index += 2;
    } else if (expression.startsWith('||', index)) {
      tokens.push({ type: 'or' });
      index += 2;
    } else if (current === '!' || current === '(' || current === ')') {
      tokens.push({ type: current === '!' ? 'not' : current === '(' ? 'lparen' : 'rparen' });
      index += 1;
    } else {
      const identifier = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(expression.slice(index));
      if (!identifier) return null;
      tokens.push({ type: 'identifier', value: identifier[0] });
      index += identifier[0].length;
    }
  }
  return tokens;
}

/** A `when` clause with `!`, `&&`, `||` and parentheses into its tree; null when it does not parse. */
export function parseKeybindingWhenExpression(expression: string): KeybindingWhenNode | null {
  const parsed = tokenizeWhen(expression);
  if (!parsed || parsed.length === 0) return null;
  const tokens = parsed;
  let index = 0;

  const parsePrimary = (depth: number): KeybindingWhenNode | null => {
    if (depth > MAX_WHEN_EXPRESSION_DEPTH) return null;
    const token = tokens[index];
    if (token?.type === 'identifier') {
      index += 1;
      return { type: 'identifier', name: token.value };
    }
    if (token?.type === 'lparen') {
      index += 1;
      const inner = parseOr(depth + 1);
      if (!inner || tokens[index]?.type !== 'rparen') return null;
      index += 1;
      return inner;
    }
    return null;
  };
  const parseUnary = (depth: number): KeybindingWhenNode | null => {
    let nots = 0;
    while (tokens[index]?.type === 'not') {
      index += 1;
      nots += 1;
      if (nots > MAX_WHEN_EXPRESSION_DEPTH) return null;
    }
    let node = parsePrimary(depth);
    if (!node) return null;
    for (; nots > 0; nots--) node = { type: 'not', node };
    return node;
  };
  const parseAnd = (depth: number): KeybindingWhenNode | null => {
    let left = parseUnary(depth);
    while (left && tokens[index]?.type === 'and') {
      index += 1;
      const right = parseUnary(depth);
      left = right ? { type: 'and', left, right } : null;
    }
    return left;
  };
  function parseOr(depth: number): KeybindingWhenNode | null {
    let left = parseAnd(depth);
    while (left && tokens[index]?.type === 'or') {
      index += 1;
      const right = parseAnd(depth);
      left = right ? { type: 'or', left, right } : null;
    }
    return left;
  }

  const tree = parseOr(0);
  return tree && index === tokens.length ? tree : null;
}

/** True when the clause holds. `true` and `false` are themselves; any name the context lacks is false. */
export function evaluateWhen(
  node: KeybindingWhenNode | undefined,
  context: Readonly<Record<string, boolean>>,
): boolean {
  if (!node) return true;
  switch (node.type) {
    case 'identifier':
      if (node.name === 'true') return true;
      if (node.name === 'false') return false;
      return Object.hasOwn(context, node.name) && context[node.name] === true;
    case 'not':
      return !evaluateWhen(node.node, context);
    case 'and':
      return evaluateWhen(node.left, context) && evaluateWhen(node.right, context);
    case 'or':
      return evaluateWhen(node.left, context) || evaluateWhen(node.right, context);
  }
}

/** Every name a clause reads. */
export function whenIdentifiers(node: KeybindingWhenNode | undefined, into = new Set<string>()): Set<string> {
  if (!node) return into;
  if (node.type === 'identifier') into.add(node.name);
  else if (node.type === 'not') whenIdentifiers(node.node, into);
  else {
    whenIdentifiers(node.left, into);
    whenIdentifiers(node.right, into);
  }
  return into;
}

/** The names a clause reads that no condition provides, A→Z. */
export function unknownWhenVariables(node: KeybindingWhenNode | undefined): string[] {
  const known = new Set<string>(KEYBINDING_WHEN_VARIABLES);
  return [...whenIdentifiers(node)].filter((name) => !known.has(name)).sort();
}

export function compileKeybindingRule(rule: KeybindingRule): ResolvedKeybindingRule | null {
  const shortcut = parseKeybindingShortcut(rule.key);
  if (!shortcut) return null;
  if (rule.when === undefined) return { command: rule.command, shortcut };
  const whenAst = parseKeybindingWhenExpression(rule.when);
  return whenAst ? { command: rule.command, shortcut, whenAst } : null;
}

/** The shortcut in its one spelling: modifiers in a fixed order, then the key. */
export function encodeShortcut(shortcut: KeybindingShortcut): string {
  const parts: string[] = [];
  if (shortcut.modKey) parts.push('mod');
  if (shortcut.metaKey) parts.push('meta');
  if (shortcut.ctrlKey) parts.push('ctrl');
  if (shortcut.altKey) parts.push('alt');
  if (shortcut.shiftKey) parts.push('shift');
  parts.push(shortcut.key === ' ' ? 'space' : shortcut.key === 'escape' ? 'esc' : shortcut.key);
  return parts.join('+');
}

/** The clause in its one spelling, with parentheses only where they change the meaning. */
export function encodeWhen(node: KeybindingWhenNode | undefined): string {
  if (!node) return '';
  const wrap = (inner: KeybindingWhenNode, parent: 'not' | 'and') =>
    inner.type === 'or' || (parent === 'not' && inner.type === 'and') ? `(${encodeWhen(inner)})` : encodeWhen(inner);
  switch (node.type) {
    case 'identifier':
      return node.name;
    case 'not':
      return `!${wrap(node.node, 'not')}`;
    case 'and':
      return `${wrap(node.left, 'and')} && ${wrap(node.right, 'and')}`;
    case 'or':
      return `${encodeWhen(node.left)} || ${encodeWhen(node.right)}`;
  }
}

/** The same command, key and clause, however each is spelled (`cmd+k` and `meta+k`, `a&&b` and `a && b`). */
export function sameKeybindingRule(left: KeybindingRule, right: KeybindingRule): boolean {
  return ruleIdentity(left) === ruleIdentity(right);
}

function ruleIdentity(rule: KeybindingRule): string {
  return JSON.stringify([rule.command, shortcutContext(rule)]);
}

/** The key and clause of a rule, spelled one way, whatever the command. */
export function shortcutContext(rule: Pick<KeybindingRule, 'key' | 'when'>): string {
  const shortcut = parseKeybindingShortcut(rule.key);
  const key = shortcut ? encodeShortcut(shortcut) : rule.key;
  if (rule.when === undefined) return `${key}\u0000`;
  const whenAst = parseKeybindingWhenExpression(rule.when);
  return `${key}\u0000${whenAst ? encodeWhen(whenAst) : rule.when}`;
}

/**
 * The defaults for every command the operator's rules leave alone, then the operator's rules. A command with any rule
 * of its own drops all its defaults. The newest 256 rules are kept.
 */
export function mergeWithDefaultKeybindings(custom: readonly KeybindingRule[]): KeybindingRule[] {
  const overridden = new Set(custom.map((rule) => rule.command));
  const merged = [...DEFAULT_KEYBINDINGS.filter((rule) => !overridden.has(rule.command)), ...custom];
  return merged.slice(-MAX_KEYBINDINGS_COUNT);
}

export const keybindingIssueSchema = z.object({
  kind: z.enum(['keybindings.malformed-config', 'keybindings.invalid-entry']),
  /** The entry's place in the file, for an invalid entry. */
  index: z.number().int().optional(),
  message: z.string(),
});
export type KeybindingIssue = z.infer<typeof keybindingIssueSchema>;

export const keybindingsStateSchema = z.object({
  /** The rules in force: the defaults the file leaves alone, then the file's valid rules. Later rules win. */
  rules: z.array(keybindingRuleSchema),
  /** What in the file was ignored, and why. */
  issues: z.array(keybindingIssueSchema),
  /** Where the file lives, for the operator who edits it by hand. */
  path: z.string(),
});
export type KeybindingsState = z.infer<typeof keybindingsStateSchema>;

/** Saves a rule. With `replace`, the rule it names goes and the new one takes its place. */
export const keybindingSaveSchema = keybindingRuleSchema.extend({ replace: keybindingRuleSchema.optional() });
export type KeybindingSave = z.infer<typeof keybindingSaveSchema>;
