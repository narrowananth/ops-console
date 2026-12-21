import { z } from 'zod';

/** The commands a keybinding can run. The browser registers a handler for each where it applies. */
export const KEYBINDING_COMMANDS = [
  'sidebar.toggle',
  'workspace.focusNext',
  'workspace.focusPrevious',
  'navigation.back',
  'navigation.forward',
  'rightPanel.toggle',
  'terminal.toggle',
  'diff.toggle',
  'session.stop',
  'appearance.cycle',
  'sessions.undo',
] as const;
export type KeybindingCommand = (typeof KEYBINDING_COMMANDS)[number];

/** What each command does, as Settings › Keybindings names it. */
export const KEYBINDING_COMMAND_LABELS: Record<KeybindingCommand, string> = {
  'sidebar.toggle': 'Toggle sidebar',
  'workspace.focusNext': 'Focus next area',
  'workspace.focusPrevious': 'Focus previous area',
  'navigation.back': 'Go back',
  'navigation.forward': 'Go forward',
  'rightPanel.toggle': 'Toggle right panel',
  'terminal.toggle': 'Toggle terminals',
  'diff.toggle': 'Toggle diff',
  'session.stop': 'Stop the agent',
  'appearance.cycle': 'Switch light and dark',
  'sessions.undo': 'Undo the last Session action',
};

/** The conditions a `when` clause can name. Any other name is false. */
export const KEYBINDING_WHEN_VARIABLES = [
  'terminalFocus',
  'terminalOpen',
  'composerFocus',
  'composerEmpty',
  'editableFocus',
  'turnRunning',
  'rightPanelOpen',
  'isMac',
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
  command: z.enum(KEYBINDING_COMMANDS),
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

export const DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: '[', command: 'sidebar.toggle', when: '!editableFocus && !terminalFocus' },
  { key: 'f6', command: 'workspace.focusNext' },
  { key: 'shift+f6', command: 'workspace.focusPrevious' },
  // Some browsers keep plain F6 for their own toolbars; mod+F6 reaches the page in all of them.
  { key: 'mod+f6', command: 'workspace.focusNext' },
  { key: 'mod+shift+f6', command: 'workspace.focusPrevious' },
  { key: 'mod+[', command: 'navigation.back', when: '!terminalFocus' },
  { key: 'mod+]', command: 'navigation.forward', when: '!terminalFocus' },
  { key: 'mod+alt+b', command: 'rightPanel.toggle' },
  { key: 'mod+j', command: 'terminal.toggle' },
  { key: 'mod+d', command: 'diff.toggle', when: '!terminalFocus' },
  {
    key: 'escape',
    command: 'session.stop',
    when: 'turnRunning && !terminalFocus && (!editableFocus || (composerFocus && composerEmpty))',
  },
  { key: 'mod+alt+shift+a', command: 'appearance.cycle', when: '!terminalFocus' },
  // Only while the undo toast shows; a text field keeps its own undo.
  { key: 'mod+z', command: 'sessions.undo', when: '!editableFocus && !terminalFocus' },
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
