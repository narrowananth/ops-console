/**
 * The message syntax the catalogs use, a subset of ICU MessageFormat:
 *
 * - `{name}` puts a value in; a number formats in the interface's locale.
 * - `{count, number}` formats a number.
 * - `{count, plural, =0 {none} one {# Session} other {# Sessions}}` picks by the locale's plural rules (Polish and
 *   Russian have `few` and `many`); `=N` matches exactly first, `#` is the number.
 * - `{kind, select, file {…} other {…}}` picks by a value.
 * - `<b>…</b>`: a tag the caller draws, for links and emphasis inside a sentence.
 *
 * Apostrophes are plain text: there is no ICU quoting, so `can't` reads as written.
 */

type Node =
  | string
  | { kind: 'arg'; name: string; style: 'number' | null }
  | { kind: 'plural'; name: string; options: Record<string, Node[]> }
  | { kind: 'select'; name: string; options: Record<string, Node[]> }
  | { kind: 'pound' }
  | { kind: 'tag'; name: string; children: Node[] };

export class MessageSyntaxError extends Error {}

class Parser {
  private at = 0;
  constructor(private readonly text: string) {}

  parse(): Node[] {
    const nodes = this.nodes(null, false);
    if (this.at < this.text.length) throw this.fail('unexpected `}`');
    return nodes;
  }

  private fail(why: string) {
    return new MessageSyntaxError(`${why} at ${this.at} in "${this.text}"`);
  }

  /** Nodes up to the closing `}` of an option (`inOption`) or the closing tag `closeTag`. */
  private nodes(closeTag: string | null, inOption: boolean, inPlural = false): Node[] {
    const out: Node[] = [];
    let literal = '';
    const flush = () => {
      if (literal) out.push(literal);
      literal = '';
    };
    while (this.at < this.text.length) {
      const char = this.text[this.at];
      if (char === '}') {
        if (!inOption) throw this.fail('unexpected `}`');
        break;
      }
      if (char === '{') {
        flush();
        out.push(this.argument());
        continue;
      }
      if (char === '#' && inPlural) {
        flush();
        out.push({ kind: 'pound' });
        this.at++;
        continue;
      }
      if (char === '<') {
        const close = /^<\/([a-zA-Z][\w-]*)>/.exec(this.text.slice(this.at));
        if (close) {
          if (close[1] !== closeTag) throw this.fail(`unexpected </${close[1]}>`);
          flush();
          this.at += close[0].length;
          return out;
        }
        const open = /^<([a-zA-Z][\w-]*)>/.exec(this.text.slice(this.at));
        if (open?.[1]) {
          flush();
          this.at += open[0].length;
          out.push({ kind: 'tag', name: open[1], children: this.nodes(open[1], false, inPlural) });
          continue;
        }
      }
      literal += char;
      this.at++;
    }
    if (closeTag !== null) throw this.fail(`missing </${closeTag}>`);
    flush();
    return out;
  }

  private word(): string {
    this.space();
    const match = /^[^\s{},]+/.exec(this.text.slice(this.at));
    if (!match) throw this.fail('expected a name');
    this.at += match[0].length;
    this.space();
    return match[0];
  }

  private space() {
    while (/\s/.test(this.text[this.at] ?? '')) this.at++;
  }

  private expect(char: string) {
    if (this.text[this.at] !== char) throw this.fail(`expected \`${char}\``);
    this.at++;
  }

  private argument(): Node {
    this.expect('{');
    const name = this.word();
    if (this.text[this.at] === '}') {
      this.at++;
      return { kind: 'arg', name, style: null };
    }
    this.expect(',');
    const type = this.word();
    if (type === 'number') {
      this.expect('}');
      return { kind: 'arg', name, style: 'number' };
    }
    if (type !== 'plural' && type !== 'select') throw this.fail(`unknown type ${type}`);
    this.expect(',');
    const options: Record<string, Node[]> = {};
    this.space();
    while (this.text[this.at] !== '}') {
      const key = this.word();
      this.expect('{');
      options[key] = this.nodes(null, true, type === 'plural');
      this.expect('}');
      this.space();
      if (this.at >= this.text.length) throw this.fail('missing `}`');
    }
    this.at++;
    if (!('other' in options)) throw this.fail(`${type} without an \`other\` option`);
    return { kind: type, name, options };
  }
}

export function parseMessage(text: string): Node[] {
  return new Parser(text).parse();
}

/** A value a message puts in: text, a number, or (for `formatRich`) whatever the caller draws. */
export type MessageValue = string | number | unknown;

/** What draws a tag: given the formatted children, its output. */
export type TagRenderer<R> = (children: (string | R)[]) => R;

const pluralRules = new Map<string, Intl.PluralRules>();
const numberFormats = new Map<string, Intl.NumberFormat>();

function rulesFor(locale: string): Intl.PluralRules {
  let rules = pluralRules.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRules.set(locale, rules);
  }
  return rules;
}

export function formatNumber(value: number, locale: string | undefined): string {
  const key = locale ?? '';
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale);
    numberFormats.set(key, format);
  }
  return format.format(value);
}

type Context<R> = {
  /** Picks plural forms. */
  catalogLocale: string;
  /** Formats numbers; undefined is the host's own. */
  formattingLocale: string | undefined;
  values: Record<string, MessageValue>;
  tags: Record<string, TagRenderer<R>>;
};

function render<R>(nodes: Node[], context: Context<R>, pound: number | null): (string | R)[] {
  const out: (string | R)[] = [];
  const push = (part: string | R) => {
    const last = out.length - 1;
    if (typeof part === 'string' && typeof out[last] === 'string') out[last] = out[last] + part;
    else out.push(part);
  };
  for (const node of nodes) {
    if (typeof node === 'string') push(node);
    else if (node.kind === 'pound') push(pound === null ? '#' : formatNumber(pound, context.formattingLocale));
    else if (node.kind === 'arg') {
      const value = context.values[node.name];
      if (value === undefined) push(`{${node.name}}`);
      else if (typeof value === 'number') push(formatNumber(value, context.formattingLocale));
      else if (typeof value === 'string') push(value);
      else push(value as R);
    } else if (node.kind === 'plural') {
      const raw = context.values[node.name];
      const count = typeof raw === 'number' ? raw : Number(raw);
      const exact = node.options[`=${count}`];
      const form = exact ?? node.options[rulesFor(context.catalogLocale).select(count)] ?? node.options.other ?? [];
      for (const part of render(form, context, count)) push(part);
    } else if (node.kind === 'select') {
      const raw = context.values[node.name];
      const form = node.options[String(raw)] ?? node.options.other ?? [];
      for (const part of render(form, context, pound)) push(part);
    } else {
      const children = render(node.children, context, pound);
      const draw = context.tags[node.name];
      if (draw) push(draw(children));
      else for (const part of children) push(part);
    }
  }
  return out;
}

const parsed = new Map<string, Node[]>();

function parsedMessage(text: string): Node[] {
  let nodes = parsed.get(text);
  if (!nodes) {
    nodes = parseMessage(text);
    parsed.set(text, nodes);
  }
  return nodes;
}

/** A message as text. A tag keeps its children's text. */
export function formatMessage(
  text: string,
  values: Record<string, MessageValue>,
  catalogLocale: string,
  formattingLocale: string | undefined,
): string {
  return render<string>(parsedMessage(text), { catalogLocale, formattingLocale, values, tags: {} }, null).join('');
}

/** A message as parts: strings, and what the tags and non-text values draw. */
export function formatRich<R>(
  text: string,
  values: Record<string, MessageValue>,
  tags: Record<string, TagRenderer<R>>,
  catalogLocale: string,
  formattingLocale: string | undefined,
): (string | R)[] {
  return render<R>(parsedMessage(text), { catalogLocale, formattingLocale, values, tags }, null);
}

/** The value names and tag names a message uses, so a translation can be checked against its English. */
export function messageShape(text: string): { values: string[]; tags: string[] } {
  const values = new Set<string>();
  const tags = new Set<string>();
  const walk = (nodes: Node[]) => {
    for (const node of nodes) {
      if (typeof node === 'string' || node.kind === 'pound') continue;
      if (node.kind === 'tag') {
        tags.add(node.name);
        walk(node.children);
      } else {
        values.add(node.name);
        if (node.kind !== 'arg') for (const option of Object.values(node.options)) walk(option);
      }
    }
  };
  walk(parseMessage(text));
  return { values: [...values].sort(), tags: [...tags].sort() };
}
