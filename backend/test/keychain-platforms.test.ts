import { ErrorCode } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import {
  type KeychainEntry,
  KeychainUnavailable,
  LoginKeychain,
  SPLIT_HEADER,
  SPLIT_PART_LENGTH,
} from '../src/keychain/keychain';
import { defaultLauncher } from '../src/mcp/launcher';

/** Credential Manager's items by name, each refusing a value longer than one item holds. */
class FakeStore {
  readonly items = new Map<string, string>();

  entry = (_service: string, key: string): KeychainEntry => ({
    setPassword: async (value) => {
      if (value.length > SPLIT_PART_LENGTH) throw new Error('value too long for one item');
      this.items.set(key, value);
    },
    getPassword: async () => this.items.get(key) ?? null,
    deletePassword: async () => this.items.delete(key),
  });
}

const windows = (store: FakeStore) => new LoginKeychain('t', undefined, { entry: store.entry, platform: 'win32' });

describe('Keychain on Windows', () => {
  it('keeps a value that fits in one item whole, under its own key', async () => {
    const store = new FakeStore();
    await windows(store).set('k', 'short');
    expect([...store.items]).toEqual([['k', 'short']]);
  });

  it('splits a long value across <key>#1, <key>#2… and reads it back whole', async () => {
    const store = new FakeStore();
    const value = 'x'.repeat(SPLIT_PART_LENGTH * 2 + 5);
    await windows(store).set('k', value);
    expect(store.items.get('k')).toBe(`${SPLIT_HEADER}3`);
    expect([...store.items.keys()].sort()).toEqual(['k', 'k#1', 'k#2', 'k#3']);
    expect(await windows(store).get('k')).toBe(value);
  });

  it('never cuts a surrogate pair between two parts', async () => {
    const store = new FakeStore();
    const value = `${'a'.repeat(SPLIT_PART_LENGTH - 1)}😀${'b'.repeat(10)}`;
    await windows(store).set('k', value);
    expect(store.items.get('k#1')).toBe('a'.repeat(SPLIT_PART_LENGTH - 1));
    expect(await windows(store).get('k')).toBe(value);
  });

  it('removes the parts a shorter value no longer needs', async () => {
    const store = new FakeStore();
    const keychain = windows(store);
    await keychain.set('k', 'y'.repeat(SPLIT_PART_LENGTH * 3));
    await keychain.set('k', 'z'.repeat(SPLIT_PART_LENGTH + 1));
    expect([...store.items.keys()].sort()).toEqual(['k', 'k#1', 'k#2']);
    await keychain.set('k', 'short');
    expect([...store.items]).toEqual([['k', 'short']]);
  });

  it('deletes every part with the key', async () => {
    const store = new FakeStore();
    const keychain = windows(store);
    await keychain.set('k', 'x'.repeat(SPLIT_PART_LENGTH * 2));
    await keychain.delete('k');
    expect(store.items.size).toBe(0);
    expect(await windows(store).get('k')).toBeNull();
  });

  it('fails a read whose parts are missing instead of returning part of the value', async () => {
    const store = new FakeStore();
    await windows(store).set('k', 'x'.repeat(SPLIT_PART_LENGTH * 2));
    store.items.delete('k#2');
    await expect(windows(store).get('k')).rejects.toThrow('part 2 of 2');
  });

  it('shows the masking only the whole value, never a part', async () => {
    const store = new FakeStore();
    const keychain = windows(store);
    const seen: [string, string][] = [];
    keychain.watchValues((key, value) => seen.push([key, value]));
    const value = 'x'.repeat(SPLIT_PART_LENGTH + 1);
    await keychain.set('k', value);
    expect(seen).toEqual([['k', value]]);
    expect(keychain.manifest()).toBeNull();
    keychain.confirmManifest();
    expect(keychain.manifest()).toEqual(['k']);
  });

  it('keeps a long value whole on macOS and Linux', async () => {
    const items = new Map<string, string>();
    const entry = (_service: string, key: string): KeychainEntry => ({
      setPassword: async (value) => void items.set(key, value),
      getPassword: async () => items.get(key) ?? null,
      deletePassword: async () => items.delete(key),
    });
    const value = 'x'.repeat(SPLIT_PART_LENGTH * 3);
    await new LoginKeychain('t', undefined, { entry, platform: 'linux' }).set('k', value);
    expect([...items]).toEqual([['k', value]]);
  });
});

describe('Keychain on Linux with no Secret Service', () => {
  /** What `@napi-rs/keyring` throws from the item's constructor when no Secret Service answers on D-Bus. */
  const noSecretService = (): KeychainEntry => {
    throw Object.assign(new Error("Couldn't access platform storage: PermissionDenied"), { code: 'GenericFailure' });
  };

  it('fails a write and a read with keychain_unavailable, naming GNOME Keyring or KWallet', async () => {
    const keychain = new LoginKeychain('t', undefined, { entry: noSecretService, platform: 'linux' });
    const write = keychain.set('k', 'v');
    await expect(write).rejects.toBeInstanceOf(KeychainUnavailable);
    await expect(write).rejects.toMatchObject({ status: 503, code: ErrorCode.KeychainUnavailable });
    await expect(keychain.get('k')).rejects.toThrow(/GNOME Keyring or KWallet/);
  });

  it('reads every way keyring-rs says no store answers as keychain_unavailable', async () => {
    const failing = (message: string) =>
      new LoginKeychain('t', undefined, {
        entry: () => {
          throw new Error(message);
        },
        platform: 'linux',
      });
    for (const message of [
      'NoStorageAccess(PermissionDenied)',
      'No default store has been set',
      'Platform secure storage failure: org.freedesktop.DBus.Error.ServiceUnknown: The name is not activatable',
      'Platform secure storage failure: Failed to connect to socket /run/user/1000/bus: No such file or directory',
      'Platform secure storage failure: org.freedesktop.secrets was not provided by any .service files',
    ]) {
      await expect(failing(message).get('k')).rejects.toBeInstanceOf(KeychainUnavailable);
    }
  });

  it('passes any other store failure on as it is, and does so off Linux', async () => {
    const failing = (message: string, platform: NodeJS.Platform = 'linux') =>
      new LoginKeychain('t', undefined, {
        entry: () => {
          throw new Error(message);
        },
        platform,
      });
    await expect(failing('Platform secure storage failure: locked').get('k')).rejects.toThrow('locked');
    await expect(failing('No matching entry found in secure storage').get('k')).rejects.toThrow('No matching entry');
    await expect(
      failing("Couldn't access platform storage: PermissionDenied", 'darwin').get('k'),
    ).rejects.not.toBeInstanceOf(KeychainUnavailable);
  });
});

describe('default launcher', () => {
  it('is the installed command under each OS install folder, and the bundled node.exe on Windows', () => {
    expect(defaultLauncher('darwin', '/Users/o', {})).toBe('/Users/o/.ops-console/current/bin/ops-console');
    expect(defaultLauncher('linux', '/home/o', {})).toBe('/home/o/.ops-console/current/bin/ops-console');
    expect(defaultLauncher('win32', 'C:\\Users\\o', { LOCALAPPDATA: 'C:\\Users\\o\\AppData\\Local' })).toBe(
      'C:\\Users\\o\\AppData\\Local\\ops-console\\current\\node\\node.exe',
    );
  });

  it('is OPS_CONSOLE_LAUNCHER when set', () => {
    expect(defaultLauncher('win32', 'C:\\Users\\o', { OPS_CONSOLE_LAUNCHER: 'C:\\dev\\oc.cmd' })).toBe(
      'C:\\dev\\oc.cmd',
    );
  });
});
