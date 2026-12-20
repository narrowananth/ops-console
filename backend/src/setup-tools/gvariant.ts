/**
 * A value in GVariant's text form, as `gdbus call` prints it: a tuple or an array is an array, a dictionary an object
 * keyed by its keys' text, a variant the value inside it. A number is a JS number and a byte string a string.
 */
export type GValue = string | number | boolean | null | GValue[] | { [key: string]: GValue };

/** Words `g_variant_print` puts before a value to name its type. */
const TYPE_WORDS = new Set([
  'boolean',
  'byte',
  'int16',
  'uint16',
  'int32',
  'uint32',
  'int64',
  'uint64',
  'handle',
  'double',
  'string',
  'objectpath',
  'signature',
]);

const SIMPLE_ESCAPES: Record<string, string> = {
  a: '\x07',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
};

/** Parses `text`; throws on anything that is not one whole GVariant value. */
export function parseGVariant(text: string): GValue {
  let at = 0;

  const fail = (what: string): never => {
    throw new Error(`gdbus printed ${what} at ${at}: ${text.slice(at, at + 40)}`);
  };
  const space = () => {
    while (at < text.length && /\s/.test(text[at] as string)) at++;
  };
  const take = (char: string) => {
    space();
    if (text[at] !== char) fail(`no ${char}`);
    at++;
  };
  const peek = () => {
    space();
    return text[at];
  };

  /** Items up to `close`, each read by `item`, with an optional comma after the last. */
  const list = <T>(close: string, item: () => T): T[] => {
    const items: T[] = [];
    while (peek() !== close) {
      items.push(item());
      if (peek() === ',') at++;
      else if (peek() !== close) fail(`no , or ${close}`);
    }
    at++;
    return items;
  };

  const quoted = (): string => {
    const quote = text[at];
    at++;
    let out = '';
    while (at < text.length && text[at] !== quote) {
      const char = text[at] as string;
      if (char !== '\\') {
        out += char;
        at++;
        continue;
      }
      const next = text[at + 1] ?? '';
      if (next === 'u' || next === 'U') {
        const digits = next === 'u' ? 4 : 8;
        const hex = text.slice(at + 2, at + 2 + digits);
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== digits) fail('a bad \\u escape');
        out += String.fromCodePoint(Number.parseInt(hex, 16));
        at += 2 + digits;
      } else if (/[0-7]/.test(next)) {
        const octal = /^[0-7]{1,3}/.exec(text.slice(at + 1))?.[0] ?? '';
        out += String.fromCharCode(Number.parseInt(octal, 8));
        at += 1 + octal.length;
      } else {
        out += SIMPLE_ESCAPES[next] ?? next;
        at += 2;
      }
    }
    if (at >= text.length) fail('an unclosed string');
    at++;
    return out;
  };

  const value = (): GValue => {
    const char = peek();
    if (char === undefined) return fail('nothing');
    if (char === '@') {
      // A type string such as `@ao` or `@a{ss}`, then the value it types.
      at++;
      let depth = 0;
      while (at < text.length) {
        const c = text[at] as string;
        if (c === '{' || c === '(') depth++;
        else if (c === '}' || c === ')') depth--;
        else if (depth === 0 && /\s/.test(c)) break;
        at++;
      }
      return value();
    }
    if (char === '(') {
      at++;
      return list(')', value);
    }
    if (char === '[') {
      at++;
      return list(']', value);
    }
    if (char === '{') {
      at++;
      const entries = list('}', () => {
        const key = value();
        take(':');
        return [String(key), value()] as const;
      });
      return Object.fromEntries(entries);
    }
    if (char === '<') {
      at++;
      const inner = value();
      take('>');
      return inner;
    }
    if (char === "'" || char === '"') return quoted();
    if (char === 'b' && (text[at + 1] === "'" || text[at + 1] === '"')) {
      at++;
      return quoted();
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(at))?.[0];
    if (word !== undefined) {
      at += word.length;
      if (word === 'true') return true;
      if (word === 'false') return false;
      if (word === 'nothing') return null;
      if (word === 'just' || TYPE_WORDS.has(word)) return value();
      return fail(`the word ${word}`);
    }
    const number = /^[-+]?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|inf|nan)/.exec(text.slice(at))?.[0];
    if (number === undefined) return fail('an unknown value');
    at += number.length;
    return Number(number);
  };

  const result = value();
  space();
  if (at !== text.length) fail('more after the value');
  return result;
}
