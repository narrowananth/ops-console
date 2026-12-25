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

/** The value as it is, and as JSON, a URL and base64 (without padding) carry it. */
function formsOf(value: string): string[] {
  return [
    ...new Set([
      value,
      JSON.stringify(value).slice(1, -1),
      encodeURIComponent(value),
      Buffer.from(value).toString('base64').replace(/=+$/, ''),
    ]),
  ];
}

/**
 * The secret values the daemon holds: the Keychain items it read or wrote and the secrets of Anonymous Sessions. Text
 * that leaves the daemon for the operator goes through `maskSecrets`. Memory only.
 */
class SecretValues {
  private readonly values = new Set<string>();
  /** Every form of every value, longest first. */
  private forms: string[] = [];
  private global: RegExp | null = null;
  private single: RegExp | null = null;

  add(value: string): void {
    const kept = value.trim();
    // A Secret reference names where a secret lives, not the secret.
    if (kept.length < MIN_LENGTH || this.values.has(kept) || isSecretReference(kept)) return;
    this.values.add(kept);
    this.forms = [...new Set([...this.forms, ...formsOf(kept)])].sort((a, b) => b.length - a.length);
    const source = this.forms.map(literal).join('|');
    this.global = new RegExp(source, 'g');
    this.single = new RegExp(source);
  }

  clear(): void {
    this.values.clear();
    this.forms = [];
    this.global = null;
    this.single = null;
  }

  mask(text: string): string {
    return this.global ? text.replace(this.global, REDACTED) : text;
  }

  get empty(): boolean {
    return this.single === null;
  }

  contains(text: string): boolean {
    return this.single?.test(text) ?? false;
  }

  /** How many characters at the end of `text` could be the start of a secret. */
  heldTail(text: string): number {
    let held = 0;
    const last = text.charCodeAt(text.length - 1);
    for (const form of this.forms) {
      for (let size = Math.min(form.length - 1, text.length); size > held; size--) {
        if (form.charCodeAt(size - 1) === last && text.endsWith(form.slice(0, size))) {
          held = size;
          break;
        }
      }
    }
    return held;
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
  if (kept.length === 0) return text;
  const form = (value: string) => {
    if (value.length >= MIN_LENGTH) return literal(value);
    const before = /^[A-Za-z0-9]/.test(value) ? '(?<![A-Za-z0-9])' : '';
    const after = /[A-Za-z0-9]$/.test(value) ? '(?![A-Za-z0-9])' : '';
    return `${before}${literal(value)}${after}`;
  };
  return text.replace(new RegExp(kept.map(form).join('|'), 'g'), '***');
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
