/**
 * `service.env` in the data folder: `KEY=VALUE` lines the daemon adds to its environment at each start. Values are
 * literal: quotes keep spaces and `#`, nothing expands. The file survives installs and updates.
 */
export const SERVICE_ENV_FILE = 'service.env';

/** `true` listens on the network at start (Remote access `lan`); `false` keeps a `lan` console on this machine only. */
export const LAN_ENV = 'OPS_CONSOLE_LAN';

/** What `service.env` cannot set: the search path and the variables the console sets for itself. */
export const SERVICE_ENV_FORBIDDEN = ['PATH', 'OPS_CONSOLE_DATA_DIR', 'NODE_COMPILE_CACHE', 'UV_THREADPOOL_SIZE'];

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ASSIGNMENT = /^\s*(?:export\s+)?([^\s#=][^=]*?)\s*=(.*)$/;
const QUOTES = ['"', "'", '`'];

/** One assignment's value from its first line on; quoted values may run over lines. Returns the value and lines used. */
function readValue(first: string, rest: string[]): { value: string; used: number } {
  const text = first.trimStart();
  const quote = text[0];
  if (quote !== undefined && QUOTES.includes(quote)) {
    let body = text.slice(1);
    let used = 0;
    while (true) {
      const end = body.indexOf(quote);
      if (end !== -1) {
        const value = body.slice(0, end);
        return { value: quote === '"' ? value.replaceAll('\\n', '\n') : value, used };
      }
      const next = rest[used];
      if (next === undefined) return { value: `${quote}${body}`, used };
      body = `${body}\n${next}`;
      used += 1;
    }
  }
  const comment = text.search(/\s#/);
  return { value: (comment === -1 ? text : text.slice(0, comment)).trim(), used: 0 };
}

export type ServiceEnv = {
  values: Record<string, string>;
  /** Names that `service.env` may not set, or that are not variable names; left out of `values`. */
  ignored: string[];
};

/** Reads `service.env`: comments, blank lines and `export ` are allowed; a later line wins. */
export function parseServiceEnv(text: string): ServiceEnv {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const values: Record<string, string> = {};
  const ignored: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? '';
    if (/^\s*(#|$)/.test(line)) continue;
    const match = ASSIGNMENT.exec(line);
    if (!match) continue;
    const name = match[1] ?? '';
    const { value, used } = readValue(match[2] ?? '', lines.slice(at + 1));
    at += used;
    if (!NAME.test(name) || SERVICE_ENV_FORBIDDEN.includes(name.toUpperCase())) {
      if (!ignored.includes(name)) ignored.push(name);
      continue;
    }
    values[name] = value;
  }
  return { values, ignored };
}

/**
 * Sets `key` to `value` in the file's text: the first line that sets it is replaced, later ones dropped, comments and
 * other lines kept as written. A new key goes at the end.
 */
export function upsertServiceEnv(text: string, key: string, value: string): string {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  const out: string[] = [];
  let set = false;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const match = /^\s*(#|$)/.test(line) ? null : ASSIGNMENT.exec(line);
    if (!match) {
      out.push(line);
      continue;
    }
    const { used } = readValue(match[2] ?? '', lines.slice(at + 1));
    if ((match[1] ?? '') === key) {
      if (!set) out.push(`${key}=${value}`);
      set = true;
    } else {
      out.push(...lines.slice(at, at + used + 1));
    }
    at += used;
  }
  if (!set) out.push(`${key}=${value}`);
  return `${out.filter((line, at) => !(at === 0 && line === '' && out.length > 1)).join('\n')}\n`;
}

/** `OPS_CONSOLE_LAN` as a boolean; null when unset or not one of true, false, 1, 0, yes, no. */
export function lanFromEnv(value: string | undefined): boolean | null {
  const text = value?.trim().toLowerCase();
  if (text === 'true' || text === '1' || text === 'yes') return true;
  if (text === 'false' || text === '0' || text === 'no') return false;
  return null;
}
