import {
  AccessLevel,
  CONNECTION_TYPES,
  ConnectorId,
  HealthStatus,
  InteractionMode,
  isSecretReference,
} from '@ops-console/shared';
import { REDACTED } from '../action-log/redact';

/** A shorter value would hit ordinary words. */
const MIN_LENGTH = 6;

/** A JSON field that holds a secret: `access_token`, `refresh_token`, `client_secret`, `password`, `private_key`. */
const SECRET_FIELD = /(?:token|secret|password|passwd|private_key|api_?key)$/i;

/**
 * Fields that hold one of the console's own fixed words: a Connection's type, Access Level and status, a
 * Connector's id and a Session's Interaction mode. Such a word is never a secret, though a stored secret may be the same word, as `postgres` often is for
 * a local Postgres; the field keeps it, and the secret is masked everywhere else.
 */
const FIXED_FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['type', new Set<string>(CONNECTION_TYPES)],
  ['access', new Set<string>(Object.values(AccessLevel))],
  ['status', new Set<string>(Object.values(HealthStatus))],
  ['id', new Set<string>(Object.values(ConnectorId))],
  ['connector', new Set<string>(Object.values(ConnectorId))],
  ['interaction_mode', new Set<string>(Object.values(InteractionMode))],
]);

/**
 * A field name such as `secret_stored`: the console's or a tool's own word, never a secret, so it is never masked, as a
 * stored secret such as `secret` would otherwise turn it into `[redacted]_stored`.
 */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const isFixed = (key: string, value: unknown): boolean =>
  typeof value === 'string' && (FIXED_FIELDS.get(key)?.has(value) ?? false);

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** JSON text in a string of JSON text and so on, three deep, and once more for the event or answer around it. */
const JSON_DEPTH = 4;

const code = (char: string) => char.charCodeAt(0).toString(16).padStart(4, '0');
const lower = (char: string) => `\\u${code(char)}`;
const upper = (char: string) => `\\u${code(char).toUpperCase()}`;
const phpEscape = (char: string) => (char === '/' ? '\\/' : lower(char));

/**
 * What other JSON writers escape beyond `JSON.stringify`, and how: Go and Rails, Gson, Python and Ruby, PHP with and
 * without its Unicode escapes, and .NET.
 */
const JSON_WRITERS: { escapes: RegExp; as: (char: string) => string }[] = [
  { escapes: /[&<>\u2028\u2029]/, as: lower },
  { escapes: /[&<>='\u2028\u2029]/, as: lower },
  { escapes: /[\u007f-\uffff]/, as: lower },
  { escapes: /[/\u0080-\uffff]/, as: phpEscape },
  { escapes: /[/\u2028\u2029]/, as: phpEscape },
  { escapes: /["&'+<>`\u007f-\uffff]/, as: upper },
];

const inJson = (text: string) => JSON.stringify(text).slice(1, -1);

/** `text` inside a JSON string, once for each way the writers escape it. */
function jsonForms(text: string): Set<string> {
  const forms = new Set([inJson(text)]);
  for (const { escapes, as } of JSON_WRITERS) {
    if (!escapes.test(text)) continue;
    const parts = text.split(new RegExp(`(${escapes.source})`));
    // Every second part is an escaped character.
    forms.add(parts.map((part, index) => (index % 2 === 1 ? as(part) : inJson(part))).join(''));
  }
  return forms;
}

/** A line of a key: long, and with nothing a sentence or a `BEGIN` line has. */
const KEY_LINE = /^[A-Za-z0-9+/=_-]{20,}$/;

/** `text` as a URL's path and a form carry it, with the hex digits in either case. */
function urlForms(text: string): string[] {
  // Through a Buffer, as `encodeURIComponent` throws on half a surrogate pair.
  const forms = [
    encodeURIComponent(Buffer.from(text).toString()),
    new URLSearchParams([['', text]]).toString().slice(1),
  ];
  return [...forms, ...forms.map((form) => form.replace(/%[0-9A-F]{2}/g, (byte) => byte.toLowerCase()))];
}

/**
 * `text` in base64 without padding, and what a longer text that holds it has in its base64, as `Basic` and the base64 of
 * `user:password` does: one for each of the three places in a group it can start at, without the characters at either
 * end that its neighbours decide too. Each also in the alphabet URLs use.
 */
function base64Forms(text: string): string[] {
  const bytes = Buffer.from(text);
  const inside = [0, 1, 2].map((before) =>
    Buffer.concat([Buffer.alloc(before), bytes])
      .toString('base64')
      .slice(Math.ceil((before * 8) / 6), Math.floor(((before + bytes.length) * 8) / 6)),
  );
  const forms = [bytes.toString('base64').replace(/=+$/, ''), ...inside];
  return [...forms, ...forms.map((form) => form.replaceAll('+', '-').replaceAll('/', '_'))];
}

/**
 * The value as it is and with the CR LF line ends a terminal prints, both also as JSON carries them, the value as a URL
 * and base64 carry it, and each line of a key on its own, as a tool that numbers lines prints it.
 */
function formsOf(value: string): string[] {
  const forms: string[] = [];
  for (const printed of [value, value.replace(/\r?\n/g, '\r\n')]) {
    forms.push(printed);
    for (let form of jsonForms(printed)) {
      forms.push(form);
      for (let depth = 1; depth < JSON_DEPTH; depth++) {
        form = inJson(form);
        forms.push(form);
      }
    }
  }
  const lines = value.split(/\r?\n/);
  if (lines.length > 1) forms.push(...lines.filter((line) => KEY_LINE.test(line)));
  return [...forms, ...urlForms(value), ...base64Forms(value)];
}

/** A hash of the last `MIN_LENGTH` (6) characters read: 5 of its 30 bits go with each new one. */
const rolled = (hash: number, code: number) => ((hash << 5) ^ code) & 0x3fffffff;
/** The hash's place in a table of 2^20. */
const slot = (hash: number) => Math.imul(hash, 0x9e3779b1) >>> 12;

/** Much faster than the string method when both are long. */
const startsWith = (text: string, start: string) => text.slice(0, start.length) === start;

/**
 * The secret values the daemon holds: the Keychain items it read or wrote and the secrets of Anonymous Sessions. Text
 * that leaves the daemon for the operator goes through `maskSecrets`. Memory only.
 *
 * Forms are found by a sorted list, not a regular expression: one of a long value, or of many, can fail to compile,
 * and then nothing is masked.
 */
class SecretValues {
  private readonly values = new Set<string>();
  /** Whether `values` changed since the fields below were built from it. */
  private stale = false;
  /** Every form of every value, in the order `<` gives. */
  private forms: string[] = [];
  /** For each form, the place of the longest other form it starts with, or -1. */
  private within: number[] = [];
  /** 1 at the slot of each form's first `MIN_LENGTH` characters. */
  private starts = new Uint8Array(0);
  private longest = 0;

  add(value: string): void {
    const kept = value.trim();
    // A Secret reference names where a secret lives, not the secret.
    if (kept.length < MIN_LENGTH || this.values.has(kept) || isSecretReference(kept)) return;
    this.values.add(kept);
    this.stale = true;
  }

  clear(): void {
    this.values.clear();
    this.forms = [];
    this.stale = true;
  }

  mask(text: string): string {
    let masked = '';
    let done = 0;
    for (let hit = this.find(text, 0); hit; hit = this.find(text, done)) {
      masked += text.slice(done, hit.at) + REDACTED;
      done = hit.at + hit.form.length;
    }
    return done === 0 ? text : masked + text.slice(done);
  }

  get empty(): boolean {
    return this.values.size === 0;
  }

  contains(text: string): boolean {
    return this.find(text, 0) !== null;
  }

  /** How many characters at the end of `text` could be the start of a secret. */
  heldTail(text: string): number {
    if (this.empty) return 0;
    this.build();
    const first = Math.max(0, text.length - this.longest + 1);
    for (let at = this.start(text, first); at < text.length; at = this.start(text, at + 1)) {
      const rest = text.slice(at);
      // The forms that go on from `rest` come right after it.
      if (startsWith(this.forms[this.upTo(rest)] ?? '', rest)) return rest.length;
    }
    return 0;
  }

  /** Once for all the values added since the last read, so a page full of them costs one build. */
  private build(): void {
    if (!this.stale) return;
    this.forms = [...new Set([...this.values].flatMap(formsOf))].sort();
    this.within = [];
    this.starts = new Uint8Array(2 ** 20);
    this.longest = 0;
    for (const [index, form] of this.forms.entries()) {
      let shorter = index - 1;
      while (shorter >= 0 && !startsWith(form, this.forms[shorter] ?? '')) shorter = this.within[shorter] ?? -1;
      this.within.push(shorter);
      let hash = 0;
      for (let at = 0; at < MIN_LENGTH; at++) hash = rolled(hash, form.charCodeAt(at));
      this.starts[slot(hash)] = 1;
      this.longest = Math.max(this.longest, form.length);
    }
    this.stale = false;
  }

  /** The first form in `text` from `from` on, the longest of those that start there. */
  private find(text: string, from: number): { at: number; form: string } | null {
    if (this.empty) return null;
    this.build();
    for (let at = this.start(text, from); at <= text.length - MIN_LENGTH; at = this.start(text, at + 1)) {
      const here = text.slice(at, at + this.longest);
      // Every form `here` starts with is the last one up to `here`, or one that form starts with.
      let index = this.upTo(here) - 1;
      while (index >= 0 && !startsWith(here, this.forms[index] ?? '')) index = this.within[index] ?? -1;
      const form = this.forms[index];
      if (form !== undefined) return { at, form };
    }
    return null;
  }

  /** The first place from `from` on where a form may start, or where the text is too short to tell. */
  private start(text: string, from: number): number {
    let hash = 0;
    for (let at = from; at < text.length; at++) {
      hash = rolled(hash, text.charCodeAt(at));
      if (this.starts[slot(hash)] === 1 && at - from >= MIN_LENGTH - 1) return at - MIN_LENGTH + 1;
    }
    return Math.max(from, text.length - MIN_LENGTH + 1);
  }

  /** How many forms come before `text` or are the same. */
  private upTo(text: string): number {
    let low = 0;
    let high = this.forms.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.forms[middle] ?? '') <= text) low = middle + 1;
      else high = middle;
    }
    return low;
  }
}

const secrets = new SecretValues();

/**
 * `text` with each of `values` replaced by `***`. A value under `MIN_LENGTH` is replaced only where it stands alone, not
 * inside a word or number: a short password in `redis://u:pw12@host` goes, and a server's `REDIS_DB=0` does not turn
 * `-32001` into `-32******1`.
 */
export function scrubValues(text: string, values: Iterable<string>): string {
  const kept = [...new Set(values)].filter((value) => value !== '').sort((a, b) => b.length - a.length);
  return kept.reduce((shown, value) => {
    // A regular expression of a very long value can fail to compile.
    if (value.length >= MIN_LENGTH) return shown.replaceAll(value, '***');
    const before = /^[A-Za-z0-9]/.test(value) ? '(?<![A-Za-z0-9])' : '';
    const after = /[A-Za-z0-9]$/.test(value) ? '(?![A-Za-z0-9])' : '';
    return shown.replace(new RegExp(`${before}${literal(value)}${after}`, 'g'), '***');
  }, text);
}

/** Masks `value` from now on; a JSON object adds the values of its secret fields instead. */
export function rememberSecret(value: string): void {
  const parsed = parseObject(value);
  if (parsed === null) secrets.add(value);
  else for (const field of secretFields(parsed)) secrets.add(field);
}

/** Every value is forgotten; the daemon stopped. */
export function forgetSecrets(): void {
  secrets.clear();
}

export function hasSecrets(): boolean {
  return !secrets.empty;
}

/** `text` with every secret value in it, in any of its forms, replaced by `[redacted]`. */
export function maskSecrets(text: string): string {
  return secrets.mask(text);
}

/** The first `max` characters of the masked text: cut before it is masked, a secret at the cut would keep its first part. */
export function maskedStart(text: string, max: number): string {
  return maskSecrets(text).slice(0, max);
}

/** Serialized JSON with the secrets in its strings masked, still valid JSON. */
export function maskJsonText(json: string): string {
  return secrets.contains(json) ? JSON.stringify(maskStrings(JSON.parse(json))) : json;
}

/** A JSON value with the secrets in its strings masked: `value` itself when it holds none. */
export function maskJsonValue(value: unknown): unknown {
  if (secrets.empty) return value;
  const json = JSON.stringify(value);
  return json !== undefined && secrets.contains(json) ? maskStrings(JSON.parse(json)) : value;
}

/**
 * Masks text that arrives in pieces, such as a process's output. The end of a piece that could be the start of a
 * secret is held back until the next piece shows whether it is one.
 */
export class SecretStream {
  private carried = '';

  /** What of the text so far can go out now. */
  push(piece: string): string {
    const text = secrets.mask(this.carried + piece);
    const held = text ? secrets.heldTail(text) : 0;
    this.carried = text.slice(text.length - held);
    return text.slice(0, text.length - held);
  }

  /** What is still held back, now that nothing follows. */
  end(): string {
    const rest = this.carried;
    this.carried = '';
    return rest;
  }

  get holding(): boolean {
    return this.carried !== '';
  }
}

function maskStrings(value: unknown): unknown {
  if (typeof value === 'string') return secrets.mask(value);
  if (Array.isArray(value)) return value.map(maskStrings);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        FIELD_NAME.test(key) ? key : secrets.mask(key),
        isFixed(key, inner) ? inner : maskStrings(inner),
      ]),
    );
  }
  return value;
}

function parseObject(text: string): object | null {
  if (!/^\s*[{[]/.test(text)) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function secretFields(value: object): string[] {
  return Object.entries(value).flatMap(([key, inner]) => {
    if (typeof inner === 'string') return SECRET_FIELD.test(key) ? [inner] : [];
    return inner !== null && typeof inner === 'object' ? secretFields(inner) : [];
  });
}
