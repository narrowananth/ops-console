import { ErrorCode } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { parseGVariant } from '../src/setup-tools/gvariant';
import { type RunTool, SecurityCliKeychain } from '../src/setup-tools/local-sources';
import {
  CredentialManagerKeychain,
  decodeCredentialBlob,
  SecretServiceKeychain,
} from '../src/setup-tools/os-keychains';

/** What `gdbus` printed against GNOME Keyring in Debian bookworm, with `secret-tool store` and the console's own item. */
const SEARCH =
  "([objectpath '/org/freedesktop/secrets/collection/login/1', '/org/freedesktop/secrets/collection/login/2'], [objectpath '/org/freedesktop/secrets/collection/login/3'])\n";
const ITEMS: Record<string, string> = {
  '/org/freedesktop/secrets/collection/login/1':
    "({'Locked': <false>, 'Attributes': <{'service': 'ops-console', 'username': 'connection:1'}>, 'Label': <'keyring:connection:1@ops-console'>, 'Type': <''>, 'Created': <uint64 1797696982>, 'Modified': <uint64 1797696982>},)\n",
  '/org/freedesktop/secrets/collection/login/2':
    "({'Locked': <false>, 'Attributes': <{'account': 'reader', 'service': 'TablePlus'}>, 'Label': <'TablePlus pg'>, 'Type': <''>, 'Created': <uint64 1797696982>, 'Modified': <uint64 1797696982>},)\n",
  '/org/freedesktop/secrets/collection/login/3':
    "({'Locked': <true>, 'Attributes': <{'protocol': 'postgres', 'server': 'db.example.com', 'user': \"o'neil\"}>, 'Label': <\"Weird 'label' \\\"x\\\" \\u00fc\">, 'Type': <''>, 'Created': <uint64 1797696982>, 'Modified': <uint64 1797696982>},)\n",
};

type Call = { file: string; args: string[]; env?: NodeJS.ProcessEnv };

/** `gdbus` and `secret-tool` answering as the captured session did; `secrets` holds what `lookup` prints. */
function secretService(
  secrets: Record<string, string> = {},
  failure?: object,
  noSecretTool = false,
  items: Record<string, string> = ITEMS,
) {
  const calls: Call[] = [];
  const run: RunTool = async (file, args, options) => {
    calls.push({ file, args, env: options?.env });
    if (failure) throw failure;
    if (file === 'secret-tool') {
      if (noSecretTool) throw Object.assign(new Error('spawn secret-tool ENOENT'), { code: 'ENOENT' });
      const secret = secrets[args.slice(1).join(' ')];
      if (secret === undefined) throw Object.assign(new Error('exit 1'), { code: 1 });
      return secret;
    }
    const objectPath = args[args.indexOf('--object-path') + 1] ?? '';
    if (objectPath !== '/org/freedesktop/secrets') return items[objectPath] ?? '';
    return items === ITEMS ? SEARCH : `([${Object.keys(items).map((item) => `objectpath '${item}'`)}], @ao [])\n`;
  };
  return { keychain: new SecretServiceKeychain(run, {}), calls };
}

describe('GVariant text', () => {
  it('reads what gdbus prints: tuples, typed arrays, dictionaries, variants, quotes and escapes', () => {
    expect(parseGVariant('(@ao [], @ao [])')).toEqual([[], []]);
    expect(parseGVariant("(<''>, objectpath '/org/freedesktop/secrets/session/s2')")).toEqual([
      '',
      '/org/freedesktop/secrets/session/s2',
    ]);
    expect(parseGVariant(ITEMS['/org/freedesktop/secrets/collection/login/3'] as string)).toEqual([
      {
        Locked: true,
        Attributes: { protocol: 'postgres', server: 'db.example.com', user: "o'neil" },
        Label: 'Weird \'label\' "x" ü',
        Type: '',
        Created: 1797696982,
        Modified: 1797696982,
      },
    ]);
    expect(parseGVariant("{'a': <@a{ss} {}>, 'b': <int32 -4>, 'c': <'\\U0001F600\\n'>}")).toEqual({
      a: {},
      b: -4,
      c: '😀\n',
    });
  });

  it('refuses text that is not one value', () => {
    expect(() => parseGVariant("('open")).toThrow();
    expect(() => parseGVariant('(1,) extra')).toThrow();
  });
});

/** One generic item as `security dump-keychain` prints it. */
const dumped = (service: string, account: string) => `keychain: "/Users/op/Library/Keychains/login.keychain-db"
version: 512
class: "genp"
attributes:
    "acct"<blob>="${account}"
    "svce"<blob>="${service}"
`;

/** `security` over those items; every secret it hands over is `pw`. */
function loginKeychain(dump: string) {
  const calls: string[][] = [];
  const run: RunTool = async (_file, args) => {
    calls.push(args);
    return args[0] === 'dump-keychain' ? dump : 'pw\n';
  };
  return { keychain: new SecurityCliKeychain(run, { OPS_CONSOLE_KEYCHAIN_SERVICE: 'my-console' }, 'darwin'), calls };
}

describe('login Keychain import (macOS)', () => {
  const OWN = ['ops-console', 'ops-console-dev', 'my-console'];

  it("lists other apps' items, never the console's own, which take no place in the list", async () => {
    const own = Array.from({ length: 200 }, (_, n) => dumped(OWN[n % OWN.length] as string, `connection:${n}`));
    const { keychain } = loginKeychain([...own, dumped('other-app', 'reader')].join(''));
    expect(await keychain.items('')).toEqual([{ kind: 'generic', service: 'other-app', account: 'reader', label: '' }]);
    expect(await keychain.items('console')).toEqual([]);
  });

  it("reads another app's secret, and asks for none of the console's own or for an item with no service", async () => {
    const { keychain, calls } = loginKeychain('');
    for (const service of [...OWN, 'OPS-Console', '']) {
      expect(await keychain.read({ kind: 'generic', service, account: '' })).toBeNull();
    }
    expect(calls).toEqual([]);
    expect(await keychain.read({ kind: 'generic', service: 'other-app', account: 'reader' })).toBe('pw');
    expect(calls).toEqual([['find-generic-password', '-s', 'other-app', '-a', 'reader', '-w']]);
  });
});

describe('Secret Service import (Linux)', () => {
  it("lists other apps' items, locked ones too, by name and never the console's own", async () => {
    const { keychain, calls } = secretService();
    expect(await keychain.items('')).toEqual([
      { kind: 'generic', service: 'TablePlus', account: 'reader', label: 'TablePlus pg' },
      { kind: 'internet', service: 'db.example.com', account: "o'neil", label: 'Weird \'label\' "x" ü' },
    ]);
    expect(await keychain.items('tableplus')).toHaveLength(1);
    expect(calls.every((call) => call.file === 'gdbus')).toBe(true);
    expect(calls.some((call) => call.args.some((arg) => /GetSecret|OpenSession/.test(arg)))).toBe(false);
  });

  it("reads an item's secret through secret-tool with that item's attributes", async () => {
    const { keychain, calls } = secretService({ "protocol postgres server db.example.com user o'neil": 'pw "1"' });
    expect(await keychain.read({ kind: 'generic', service: 'db.example.com', account: '' })).toBe('pw "1"');
    expect(calls.at(-1)).toMatchObject({
      file: 'secret-tool',
      args: ['lookup', 'protocol', 'postgres', 'server', 'db.example.com', 'user', "o'neil"],
    });
  });

  it("reads no secret when another item, the console's own included, has every attribute of the one named", async () => {
    const item = (label: string, attributes: string) =>
      `({'Locked': <false>, 'Attributes': <{${attributes}}>, 'Label': <'${label}'>},)\n`;
    const { keychain, calls } = secretService(
      { 'app notes': "another app's", 'username connection:1': "the console's", 'app notes kind work': 'its own' },
      undefined,
      false,
      {
        '/1': item('Notes', "'app': 'notes'"),
        '/2': item('Notes work', "'app': 'notes', 'kind': 'work'"),
        '/3': item('Planted', "'username': 'connection:1'"),
        '/4': item('own', "'service': 'ops-console', 'username': 'connection:1'"),
      },
    );
    for (const service of ['Notes', 'Planted']) {
      await expect(keychain.read({ kind: 'generic', service, account: '' })).rejects.toThrow(
        `another item has every attribute ${service} has, so its secret cannot be told apart: ask with request_secret`,
      );
    }
    expect(calls.filter((call) => call.file === 'secret-tool')).toEqual([]);
    expect(await keychain.read({ kind: 'generic', service: 'Notes work', account: '' })).toBe('its own');
  });

  it("reads no item for a name it does not hold, or for the console's own", async () => {
    const { keychain } = secretService({ 'service ops-console username connection:1': 'own' });
    expect(await keychain.read({ kind: 'generic', service: 'ops-console', account: 'connection:1' })).toBeNull();
    expect(await keychain.read({ kind: 'generic', service: 'TablePlus', account: 'someone-else' })).toBeNull();
  });

  it('says to install secret-tool when a read cannot run it', async () => {
    const { keychain } = secretService({}, undefined, true);
    await expect(keychain.read({ kind: 'generic', service: 'TablePlus', account: 'reader' })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('libsecret-tools'),
    });
  });

  it('fails with keychain_unavailable when no Secret Service answers', async () => {
    const stderr =
      'Error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name org.freedesktop.secrets was not provided by any .service files\n';
    const { keychain } = secretService({}, Object.assign(new Error('exit 1'), { code: 1, stderr }));
    await expect(keychain.items('x')).rejects.toMatchObject({
      status: 503,
      code: ErrorCode.KeychainUnavailable,
      message: expect.stringContaining('GNOME Keyring or KWallet'),
    });
  });
});

/** What CRED_SCRIPT prints listing a Windows machine's credentials, the console's own among them. */
const CRED_LIST = JSON.stringify([
  { TargetName: 'git:https://github.com', UserName: 'octo', Type: 1 },
  { TargetName: 'connection:1.ops-console', UserName: 'connection:1', Type: 1 },
  { TargetName: 'connection:2#1.ops-console', UserName: 'connection:2#1', Type: 1 },
  { TargetName: 'fileserver.example.com', UserName: 'EXAMPLE\\op', Type: 2 },
  { TargetName: 'cert', UserName: null, Type: 3 },
]);

function credentialManager(blobs: Record<string, Buffer>) {
  const calls: Call[] = [];
  const run: RunTool = async (file, args, options) => {
    calls.push({ file, args, env: options?.env });
    const target = options?.env?.OPS_CONSOLE_CRED_TARGET;
    if (target === undefined) return `\ufeff${CRED_LIST}`;
    const blob = blobs[target];
    if (blob === undefined) throw Object.assign(new Error('exit 3'), { code: 3 });
    return blob.toString('base64');
  };
  return { keychain: new CredentialManagerKeychain(run, { PSModulePath: 'C:\\pwsh\\Modules', Path: 'C:\\x' }), calls };
}

describe('Credential Manager import (Windows)', () => {
  it("lists generic credentials and server sign-ins by name, never the console's own", async () => {
    const { keychain, calls } = credentialManager({});
    expect(await keychain.items('')).toEqual([
      { kind: 'generic', service: 'git:https://github.com', account: 'octo', label: 'git:https://github.com' },
      {
        kind: 'internet',
        service: 'fileserver.example.com',
        account: 'EXAMPLE\\op',
        label: 'fileserver.example.com',
      },
    ]);
    expect(calls[0]?.file).toBe('powershell.exe');
    expect(calls[0]?.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    expect(calls[0]?.env).not.toHaveProperty('PSModulePath');
  });

  it('reads one target through an env var, never in the script, and decodes its blob', async () => {
    const { keychain, calls } = credentialManager({ 'git:https://github.com': Buffer.from('ghp_example', 'utf8') });
    expect(await keychain.read({ kind: 'generic', service: 'git:https://github.com', account: '' })).toBe(
      'ghp_example',
    );
    const read = calls.at(-1);
    expect(read?.env).toMatchObject({ OPS_CONSOLE_CRED_TARGET: 'git:https://github.com', OPS_CONSOLE_CRED_TYPE: '1' });
    expect(read?.args).toEqual(calls[0]?.args);
  });

  it("reads no credential for a missing target or the console's own", async () => {
    const { keychain } = credentialManager({ 'connection:1.ops-console': Buffer.from('own') });
    expect(await keychain.read({ kind: 'generic', service: 'connection:1.ops-console', account: '' })).toBeNull();
    expect(await keychain.read({ kind: 'generic', service: 'nothing', account: '' })).toBeNull();
  });

  it("says Windows keeps a sign-in's password from every program", async () => {
    const { keychain } = credentialManager({ 'fileserver.example.com': Buffer.alloc(0) });
    await expect(keychain.read({ kind: 'internet', service: 'fileserver.example.com', account: '' })).rejects.toThrow(
      /request_secret/,
    );
  });

  it('decodes a blob as UTF-16LE when Windows wrote it so, else as UTF-8', () => {
    expect(decodeCredentialBlob(Buffer.from('pässwörd', 'utf16le'))).toBe('pässwörd');
    expect(decodeCredentialBlob(Buffer.from('abcd', 'utf16le'))).toBe('abcd');
    expect(decodeCredentialBlob(Buffer.from('abcd', 'utf8'))).toBe('abcd');
    expect(decodeCredentialBlob(Buffer.from('pässwörd 😀', 'utf8'))).toBe('pässwörd 😀');
    expect(decodeCredentialBlob(Buffer.from('token\0', 'utf16le'))).toBe('token');
  });
});
