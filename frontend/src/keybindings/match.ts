import {
  compileKeybindingRule,
  encodeShortcut,
  evaluateWhen,
  KEYBINDING_COMMAND_LABELS,
  type KeybindingCommand,
  type KeybindingRule,
  type KeybindingShortcut,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
  type ResolvedKeybindingRule,
} from '@ops-console/shared';

export type KeyEventLike = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

export const isMacPlatform = (platform = navigator.platform) => /mac|iphone|ipad|ipod/i.test(platform);

/** Punctuation and digits by where they sit, for a key Shift or Option turned into another character. */
const CODE_KEYS: Record<string, string> = {
  Backquote: '`',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Equal: '=',
  Minus: '-',
  Period: '.',
  Quote: "'",
  Semicolon: ';',
  Slash: '/',
};

function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return CODE_KEYS[code] ?? null;
}

/**
 * The key names a press can match: what it typed and, when that is no plain a-z or 0-9 (Shift+[ types `{`,
 * Option+K types `˚`), the key at its place.
 */
export function eventKeys(event: KeyEventLike): Set<string> {
  const typed = event.key.toLowerCase();
  const keys = new Set<string>([typed]);
  const placed = keyFromCode(event.code);
  if (placed && !/^[a-z0-9]$/.test(typed)) keys.add(placed);
  return keys;
}

/** The press is the shortcut: one of its keys, and exactly its modifiers, `mod` read as Cmd on macOS and Ctrl elsewhere. */
export function matchesShortcut(event: KeyEventLike, shortcut: KeybindingShortcut, mac: boolean): boolean {
  const meta = shortcut.metaKey || (mac && shortcut.modKey);
  const ctrl = shortcut.ctrlKey || (!mac && shortcut.modKey);
  return (
    event.metaKey === meta &&
    event.ctrlKey === ctrl &&
    event.shiftKey === shortcut.shiftKey &&
    event.altKey === shortcut.altKey &&
    eventKeys(event).has(shortcut.key)
  );
}

/** The rules, each read once; a rule that does not read is left out. */
export function compileRules(rules: readonly KeybindingRule[]): ResolvedKeybindingRule[] {
  return rules.flatMap((rule) => {
    const compiled = compileKeybindingRule(rule);
    return compiled ? [compiled] : [];
  });
}

/**
 * The commands a press may run, the last rule first: each rule whose shortcut it is, whose command `handled` says the
 * page has a handler for, and whose `when` holds. A rule for a command nothing on the page runs does not hide an older
 * rule on the same keys. The context is read only once some shortcut matches, since most presses match none.
 */
export function* matchingCommands(
  event: KeyEventLike,
  rules: readonly ResolvedKeybindingRule[],
  readContext: () => Readonly<Record<string, boolean>>,
  handled: (command: KeybindingCommand) => boolean = () => true,
  mac = isMacPlatform(),
): Generator<KeybindingCommand> {
  let context: Readonly<Record<string, boolean>> | null = null;
  const seen = new Set<KeybindingCommand>();
  for (let index = rules.length - 1; index >= 0; index--) {
    const rule = rules[index];
    if (!rule || seen.has(rule.command) || !handled(rule.command) || !matchesShortcut(event, rule.shortcut, mac))
      continue;
    context ??= readContext();
    if (!evaluateWhen(rule.whenAst, context)) continue;
    seen.add(rule.command);
    yield rule.command;
  }
}

function keyLabel(key: string): string {
  if (key === ' ') return 'Space';
  if (key.length === 1) return key.toUpperCase();
  if (key === 'escape') return 'Esc';
  if (key.startsWith('arrow')) return key.slice(5, 6).toUpperCase() + key.slice(6);
  if (/^f\d{1,2}$/.test(key)) return key.toUpperCase();
  return key.slice(0, 1).toUpperCase() + key.slice(1);
}

/** The shortcut as the keyboard shows it: `⌘⇧K` on macOS, `Ctrl+Shift+K` elsewhere. */
export function formatShortcut(shortcut: KeybindingShortcut, mac = isMacPlatform()): string {
  const parts: string[] = [];
  if (shortcut.ctrlKey || (!mac && shortcut.modKey)) parts.push(mac ? '⌃' : 'Ctrl');
  if (shortcut.altKey) parts.push(mac ? '⌥' : 'Alt');
  if (shortcut.shiftKey) parts.push(mac ? '⇧' : 'Shift');
  if (shortcut.metaKey || (mac && shortcut.modKey)) parts.push(mac ? '⌘' : 'Meta');
  parts.push(keyLabel(shortcut.key));
  return parts.join(mac ? '' : '+');
}

/** The keys a capture field records for a press, `mod` for the platform's command key; null for a modifier alone. */
export function shortcutFromEvent(event: KeyEventLike, mac = isMacPlatform()): string | null {
  const raw = event.key.toLowerCase();
  if (['meta', 'control', 'shift', 'alt', 'option', 'altgraph', 'capslock', 'dead', 'unidentified'].includes(raw))
    return null;
  // Shift or Option change the character; the key at its place is what a rule names.
  const key = raw.length === 1 && (event.shiftKey || event.altKey) ? (keyFromCode(event.code) ?? raw) : raw;
  const parts: string[] = [];
  if (mac ? event.metaKey : event.ctrlKey) parts.push('mod');
  if (mac ? event.ctrlKey : event.metaKey) parts.push(mac ? 'ctrl' : 'meta');
  if (event.altKey) parts.push('alt');
  if (event.shiftKey) parts.push('shift');
  parts.push(key === ' ' ? 'space' : key === 'escape' ? 'esc' : key === '+' ? '+' : key);
  const written = parts.join('+').replace(/\+\+$/, '++');
  const parsed = parseKeybindingShortcut(written);
  return parsed ? encodeShortcut(parsed) : null;
}

/** The chord a shortcut presses on this platform, so `mod+k` and `ctrl+k` collide off macOS. */
export function chordKey(shortcut: KeybindingShortcut, mac = isMacPlatform()): string {
  const meta = shortcut.metaKey || (mac && shortcut.modKey);
  const ctrl = shortcut.ctrlKey || (!mac && shortcut.modKey);
  return [shortcut.key, meta, ctrl, shortcut.shiftKey, shortcut.altKey].join('|');
}

/** Two clauses can hold at once: either always holds, or both are the same. `false` never holds. */
function overlaps(left: string, right: string): boolean {
  if (left === 'false' || right === 'false') return false;
  const always = (when: string) => when === '' || when === 'true';
  return always(left) || always(right) || left === right;
}

export const commandLabel = (command: KeybindingCommand) => KEYBINDING_COMMAND_LABELS[command];

/** The other commands on the same chord where both can apply, A→Z by label. */
export function conflictLabels(
  rules: readonly KeybindingRule[],
  input: { key: string; when: string; self: KeybindingRule | null },
  mac = isMacPlatform(),
): string[] {
  const shortcut = parseKeybindingShortcut(input.key);
  if (!shortcut) return [];
  const chord = chordKey(shortcut, mac);
  const when = normalWhen(input.when);
  const labels = rules.flatMap((rule) => {
    if (
      input.self &&
      rule.command === input.self.command &&
      rule.key === input.self.key &&
      rule.when === input.self.when
    )
      return [];
    const other = parseKeybindingShortcut(rule.key);
    if (!other || chordKey(other, mac) !== chord || !overlaps(normalWhen(rule.when ?? ''), when)) return [];
    return [commandLabel(rule.command)];
  });
  return [...new Set(labels)].sort((a, b) => a.localeCompare(b));
}

/** A clause in one form: `` for always, `false` for never, else its tree. */
function normalWhen(when: string): string {
  const tree = when.trim() === '' ? null : parseKeybindingWhenExpression(when);
  if (tree === null) return when.trim();
  if (tree.type === 'identifier' && (tree.name === 'true' || tree.name === 'false'))
    return tree.name === 'true' ? '' : 'false';
  return JSON.stringify(tree);
}
