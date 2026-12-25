import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { AsyncEntry } from '@napi-rs/keyring';
import { ErrorCode, KEYCHAIN_WAIT_MESSAGE } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import type { KeychainWaitTracker } from './keychain-wait';

export const KEYCHAIN = Symbol('KEYCHAIN');

/** Secrets by key in the OS secret store (ADR 0004). Values are read at the moment of use and never logged. */
export interface Keychain {
  set(key: string, value: string): Promise<void>;
  get(key: string): Promise<string | null>;
  /** The value as stored, a Secret reference in it left as it is. A Keychain that reads no reference has no need of it. */
  getStored?(key: string): Promise<string | null>;
  /** `value` with each Secret reference in it read, as an item's is, and nothing kept. Absent when it reads none. */
  resolve?(value: string): Promise<string>;
  delete(key: string): Promise<void>;
  /** The keys this app holds; `null` until the list is complete. A stand-in may keep none. */
  manifest?(): string[] | null;
  /** Calls `listener` with each value held now and each one read or written from now on, for the masking of secrets. */
  watchValues?(listener: (key: string, value: string) => void): void;
}

/** One call waits this long for the secret store to answer, then fails. */
const CALL_LIMIT_MS = 60_000;
/** A call waits this long for the handover of the items to this app, then fails. */
export const HANDOVER_LIMIT_MS = 90_000;
/**
 * Native calls in flight at once. Each holds a libuv thread while the OS waits for a password, so a few prompts
 * cannot take every thread the daemon's files, DNS and crypto share.
 */
const NATIVE_CALLS = 2;

/** A Keychain call the secret store did not answer in time, usually because it waits for the login password. */
export class KeychainTimeout extends ApiError {
  constructor() {
    super(503, ErrorCode.KeychainTimeout, KEYCHAIN_WAIT_MESSAGE);
  }
}

/**
 * On Linux with no Secret Service, GNOME Keyring or KWallet, to start. `@napi-rs/keyring` 2.1.2 says
 * `Couldn't access platform storage: PermissionDenied` from the item's constructor, with no D-Bus session and with one
 * that has no Secret Service on it (seen in `node:24-bookworm`).
 */
export const KEYCHAIN_UNAVAILABLE_MESSAGE =
  'No secret store is running on this machine: start GNOME Keyring or KWallet so the console can keep secrets';
/** keyring-rs's errors that mean no store can be reached at all: its NoStorageAccess and no default store. */
const NO_STORE = /^Couldn't access platform storage|NoStorageAccess|No default (credential )?store/i;
/**
 * A platform failure that is D-Bus finding no Secret Service to talk to. Any other platform failure, such as a locked
 * collection, and a missing entry pass on as they are.
 */
const NO_SECRET_SERVICE = /org\.freedesktop\.DBus|Failed to connect to socket|ServiceUnknown|org\.freedesktop\.secrets/;

/** Whether a Linux store error means no Secret Service runs, rather than a failure of one that does. */
export const noSecretService = (message: string): boolean => NO_STORE.test(message) || NO_SECRET_SERVICE.test(message);

/** A Linux machine with no Secret Service: nothing can be kept, and nothing is written in plain text instead. */
export class KeychainUnavailable extends ApiError {
  constructor() {
    super(503, ErrorCode.KeychainUnavailable, KEYCHAIN_UNAVAILABLE_MESSAGE);
  }
}

/**
 * Credential Manager holds at most 2,560 bytes a value: a longer value is split into parts of this many UTF-16 code
 * units, kept as `<key>#1`, `<key>#2`… while `<key>` holds `SPLIT_HEADER` and the count.
 */
export const SPLIT_PART_LENGTH = 1000;
/** Starts a split value's header. A secret never starts with NUL, so a whole value is never read as a header. */
export const SPLIT_HEADER = '\u0000ops-console-parts:';

/** The part of a Keychain item `LoginKeychain` uses; tests pass a fake that never answers. */
export interface KeychainEntry {
  setPassword(value: string): Promise<void>;
  getPassword(): Promise<string | null | undefined>;
  deletePassword(): Promise<unknown>;
}

/** `value` in parts of at most `SPLIT_PART_LENGTH` code units, never cutting a surrogate pair in two. */
function splitValue(value: string): string[] {
  const parts: string[] = [];
  for (let at = 0; at < value.length; ) {
    let end = Math.min(at + SPLIT_PART_LENGTH, value.length);
    const last = value.charCodeAt(end - 1);
    if (end < value.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    parts.push(value.slice(at, end));
    at = end;
  }
  return parts;
}

/**
 * One key's value over Credential Manager items: whole in `<key>` when it fits, else a header in `<key>` and the parts
 * in `<key>#1`…`<key>#n`. The parts are written before the header, so a reader never meets a header without its
 * parts, and parts past the value's count are deleted after it. `deletePassword` resolves `false` for an item that
 * does not exist, which ends the sweep of old parts.
 */
class SplitEntry implements KeychainEntry {
  constructor(
    private readonly item: (key: string) => KeychainEntry,
    private readonly key: string,
  ) {}

  private part(index: number): KeychainEntry {
    return this.item(`${this.key}#${index}`);
  }

  async setPassword(value: string): Promise<void> {
    if (value.length <= SPLIT_PART_LENGTH) {
      await this.item(this.key).setPassword(value);
      await this.deleteParts(1);
      return;
    }
    const parts = splitValue(value);
    for (const [index, part] of parts.entries()) await this.part(index + 1).setPassword(part);
    await this.item(this.key).setPassword(`${SPLIT_HEADER}${parts.length}`);
    await this.deleteParts(parts.length + 1);
  }

  async getPassword(): Promise<string | null> {
    const head = (await this.item(this.key).getPassword()) ?? null;
    if (head === null || !head.startsWith(SPLIT_HEADER)) return head;
    const count = Number.parseInt(head.slice(SPLIT_HEADER.length), 10);
    const parts: string[] = [];
    for (let index = 1; index <= count; index++) {
      const part = (await this.part(index).getPassword()) ?? null;
      if (part === null) throw new Error(`part ${index} of ${count} of a Keychain value is missing`);
      parts.push(part);
    }
    return parts.join('');
  }

  async deletePassword(): Promise<unknown> {
    const deleted = await this.item(this.key).deletePassword();
    await this.deleteParts(1);
    return deleted;
  }

  /** Deletes `<key>#from` and each part after it, up to the first that is not there. */
  private async deleteParts(from: number): Promise<void> {
    for (let index = from; (await this.part(index).deletePassword()) === true; index++);
  }
}

export type LoginKeychainOptions = {
  entry?: (service: string, key: string) => KeychainEntry;
  wait?: KeychainWaitTracker;
  callMs?: number;
  handoverMs?: number;
  nativeCalls?: number;
  /** Where the keys this console holds are listed, so the next handover reads them directly. Never holds a value. */
  manifestFile?: string;
  /** The OS the store belongs to: Windows splits long values, Linux reports a missing Secret Service. */
  platform?: NodeJS.Platform;
};

const manifestSchema = z.object({ keys: z.array(z.string()) });

/** What a Keychain call waits on before it reaches for its item. */
type Gate = { waitFor(key: string): Promise<unknown> };

/** Runs at most `limit` jobs at once; the rest wait their turn. */
class Slots {
  private active = 0;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  run<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active += 1;
        job()
          .then(resolve, reject)
          .finally(() => {
            this.active -= 1;
            this.queue.shift()?.();
          });
      };
      if (this.active < this.limit) start();
      else this.queue.push(start);
    });
  }
}

/**
 * Fails with `KeychainTimeout` when `work` has not settled in `ms`. The native call cannot be cancelled: whatever it
 * does later is dropped.
 */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new KeychainTimeout()), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * `service` keeps `pnpm dev`'s items (`ops-console-dev`) apart from the installed app's (`ops-console`). A use of a key
 * waits for the handover of that item to this app, which would ask for the password if this app reached for it
 * first; the wait ends after 90 seconds and each call after 60, both failing with `keychain_timeout`, and the tracker
 * shows the call from the moment it starts. A call made while the tracker already shows a wait fails at once: the
 * Mac's prompt is up. A value read or written stays in memory, since only this app writes it.
 */
export class LoginKeychain implements Keychain {
  private readonly entry: (service: string, key: string) => KeychainEntry;
  private readonly platform: NodeJS.Platform;
  private readonly callMs: number;
  private readonly handoverMs: number;
  private readonly gate: Gate;
  private readonly slots: Slots;
  private readonly values = new Map<string, string>();
  private readonly watchers = new Set<(key: string, value: string) => void>();
  /** Every key this app holds. `trusted` once a file or a finished handover says the list is complete. */
  private readonly keys = new Set<string>();
  private trusted = false;

  constructor(
    private readonly service = 'ops-console',
    ready: Promise<unknown> | Gate = Promise.resolve(),
    private readonly options: LoginKeychainOptions = {},
  ) {
    this.entry = options.entry ?? ((name, key) => new AsyncEntry(name, key));
    this.platform = options.platform ?? process.platform;
    this.callMs = options.callMs ?? CALL_LIMIT_MS;
    this.handoverMs = options.handoverMs ?? HANDOVER_LIMIT_MS;
    this.slots = new Slots(options.nativeCalls ?? NATIVE_CALLS);
    this.gate = ready instanceof Promise ? { waitFor: () => ready } : ready;
    this.loadManifest();
  }

  async set(key: string, value: string): Promise<void> {
    await this.write(key, value, true);
  }

  /** Writes an item the handover moves to this app, without waiting for the handover that is doing it. */
  async moveIn(key: string, value: string): Promise<void> {
    await this.write(key, value, false);
  }

  private async write(key: string, value: string, gated: boolean): Promise<void> {
    await this.call((entry) => entry.setPassword(value), key, gated);
    this.hold(key, value);
    this.remember(key, true);
  }

  async get(key: string): Promise<string | null> {
    const kept = this.values.get(key);
    if (kept !== undefined) return kept;
    const value = (await this.call((entry) => entry.getPassword(), key)) ?? null;
    if (value !== null) this.hold(key, value);
    return value;
  }

  watchValues(listener: (key: string, value: string) => void): void {
    this.watchers.add(listener);
    for (const [key, value] of this.values) listener(key, value);
  }

  private hold(key: string, value: string): void {
    this.values.set(key, value);
    for (const listener of this.watchers) listener(key, value);
  }

  async delete(key: string): Promise<void> {
    await this.call((entry) => entry.deletePassword(), key);
    this.values.delete(key);
    this.remember(key, false);
  }

  /** The keys this app holds, for a handover to read directly; `null` until a start has made the list complete. */
  manifest(): string[] | null {
    return this.trusted ? [...this.keys].sort() : null;
  }

  /** Says the keys seen so far, and `more`, are all there are, and keeps the list from now on. */
  confirmManifest(more: string[] = []): void {
    for (const key of more) this.keys.add(key);
    this.trusted = true;
    this.saveManifest();
  }

  private remember(key: string, held: boolean): void {
    if (held) this.keys.add(key);
    else this.keys.delete(key);
    if (this.trusted) this.saveManifest();
  }

  private loadManifest(): void {
    if (!this.options.manifestFile) return;
    try {
      const { keys } = manifestSchema.parse(JSON.parse(readFileSync(this.options.manifestFile, 'utf8')));
      for (const key of keys) this.keys.add(key);
      this.trusted = true;
    } catch {
      // No list yet: the handover scans the login keychain once, and this app lists what it moved.
    }
  }

  private saveManifest(): void {
    const file = this.options.manifestFile;
    if (!file) return;
    const temp = `${file}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ keys: [...this.keys].sort() })}\n`);
    renameSync(temp, file);
  }

  private async call<T>(use: (entry: KeychainEntry) => Promise<T>, key: string, gated = true): Promise<T> {
    if (this.options.wait?.state().waiting) throw new KeychainTimeout();
    const done = this.options.wait?.begin();
    let abandoned = false;
    try {
      if (gated) await within(this.gate.waitFor(key), this.handoverMs);
      // A call that gave up while it queued does not start its native call afterwards.
      return await within(
        this.slots.run(() => (abandoned ? Promise.reject(new KeychainTimeout()) : this.use(use, key))),
        this.callMs,
      );
    } catch (error) {
      abandoned = true;
      throw error;
    } finally {
      done?.();
    }
  }

  /** Runs `use` on the item of `key`: whole on macOS and Linux, split into parts on Windows. */
  private async use<T>(use: (entry: KeychainEntry) => Promise<T>, key: string): Promise<T> {
    try {
      const item = (name: string) => this.entry(this.service, name);
      return await use(this.platform === 'win32' ? new SplitEntry(item, key) : item(key));
    } catch (error) {
      if (this.platform === 'linux' && error instanceof Error && noSecretService(error.message)) {
        throw new KeychainUnavailable();
      }
      throw error;
    }
  }
}
