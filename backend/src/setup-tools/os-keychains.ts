import { ErrorCode } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError, validationFailed } from '../common/errors';
import { mapLimit } from '../common/map-limit';
import { execProgram } from '../common/platform';
import { type GValue, parseGVariant } from './gvariant';
import { type KeychainItem, type LocalKeychain, ownServices, type RunTool, SecurityCliKeychain } from './local-sources';

const runTool: RunTool = async (file, args, options = {}) =>
  (
    await execProgram(file, args, {
      ...options,
      maxBuffer: 50 * 1024 * 1024,
      windowsHide: true,
    })
  ).stdout;

const KEYCHAIN_ITEMS = 200;
/** Items the Secret Service reads the names of, at most: each is one `gdbus` call. */
const SCANNED_ITEMS = 2000;
const LIST_MS = 15_000;
/** Long enough for the operator to answer an unlock prompt. */
const READ_MS = 120_000;

const matches = (item: KeychainItem, filter: string) =>
  `${item.service} ${item.account} ${item.label}`.toLowerCase().includes(filter.toLowerCase());

/** The item the agent named: the same kind first, else any kind, as the agent may leave the kind out. */
function named<T extends { item: KeychainItem }>(
  found: T[],
  wanted: Pick<KeychainItem, 'kind' | 'service' | 'account'>,
): T | undefined {
  const same = found.filter(
    (entry) => entry.item.service === wanted.service && (!wanted.account || entry.item.account === wanted.account),
  );
  return same.find((entry) => entry.item.kind === wanted.kind) ?? same[0];
}

const errorCode = (error: unknown) => (error as { code?: unknown }).code;

const SECRET_SERVICE = ['--session', '--dest', 'org.freedesktop.secrets'];

/** No Secret Service answers on the session bus, or there is no session bus. */
const NO_SECRET_SERVICE =
  /ServiceUnknown|NoReply|Cannot autolaunch|Could not connect|DBUS_SESSION_BUS_ADDRESS|Error spawning command line/;

type SecretServiceEntry = { item: KeychainItem; attributes: Record<string, string> };

const itemSchema = z.tuple([
  z.object({
    Label: z.string().optional(),
    Attributes: z.record(z.string(), z.string()).optional(),
  }),
]);
const searchSchema = z.tuple([z.array(z.string()), z.array(z.string())]);

/**
 * Other apps' items in the Secret Service (GNOME Keyring, KWallet), through `gdbus`: `SearchItems` with no attributes
 * lists every item, then each item's `Label` and `Attributes`, never its secret. A read goes through `secret-tool
 * lookup` with the item's attributes, when no other item has them all: a Secret Service session belongs to the D-Bus
 * connection that opened it, so one `gdbus` call cannot read a secret with the session another opened.
 */
export class SecretServiceKeychain implements LocalKeychain {
  constructor(
    private readonly run: RunTool = runTool,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  async items(filter: string): Promise<KeychainItem[]> {
    const found = this.others(await this.entries()).map((entry) => entry.item);
    return found.filter((item) => matches(item, filter)).slice(0, KEYCHAIN_ITEMS);
  }

  async read(wanted: Pick<KeychainItem, 'kind' | 'service' | 'account'>): Promise<string | null> {
    const entries = await this.entries();
    const entry = named(this.others(entries), wanted);
    if (!entry) return null;
    const pairs = Object.entries(entry.attributes);
    if (pairs.length === 0) {
      throw validationFailed(`${wanted.service} has no attributes to look it up by: ask with request_secret`);
    }
    // `lookup` prints the secret of any item that has these attributes, more of its own or not.
    if (entries.filter((one) => pairs.every(([name, value]) => one.attributes[name] === value)).length > 1) {
      throw validationFailed(
        `another item has every attribute ${wanted.service} has, so its secret cannot be told apart: ask with request_secret`,
      );
    }
    try {
      return await this.run('secret-tool', ['lookup', ...pairs.flat()], { env: this.env, timeout: READ_MS });
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          'Reading a Secret Service item needs secret-tool (the libsecret-tools package): ask the operator to install it, or ask for the secret with request_secret',
        );
      }
      // 1: no such item, or the operator did not unlock the keyring.
      if (errorCode(error) === 1) return null;
      throw validationFailed(`the Secret Service did not hand over ${wanted.service}: failed`);
    }
  }

  /** The items of other apps: all but the console's own. */
  private others(entries: SecretServiceEntry[]): SecretServiceEntry[] {
    const own = ownServices(this.env);
    return entries.filter((entry) => !own.has(entry.attributes.service ?? ''));
  }

  private async entries(): Promise<SecretServiceEntry[]> {
    const [unlocked, locked] = searchSchema.parse(
      await this.gdbus('/org/freedesktop/secrets', 'org.freedesktop.Secret.Service.SearchItems', ['{}']),
    );
    const paths = [...unlocked, ...locked].slice(0, SCANNED_ITEMS);
    return mapLimit(paths, 8, async (path) => {
      const [props] = itemSchema.parse(
        await this.gdbus(path, 'org.freedesktop.DBus.Properties.GetAll', ['org.freedesktop.Secret.Item']),
      );
      return secretServiceEntry(props.Label ?? '', props.Attributes ?? {});
    });
  }

  private async gdbus(objectPath: string, method: string, args: string[]): Promise<GValue> {
    let stdout: string;
    try {
      stdout = await this.run(
        'gdbus',
        ['call', ...SECRET_SERVICE, '--object-path', objectPath, '--method', method, ...args],
        { env: this.env, timeout: LIST_MS },
      );
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          'Listing the Secret Service needs gdbus (the libglib2.0-bin package), which this machine lacks: ask for the secret with request_secret',
        );
      }
      const stderr = String((error as { stderr?: unknown }).stderr ?? '');
      if (NO_SECRET_SERVICE.test(stderr)) {
        throw new ApiError(
          503,
          ErrorCode.KeychainUnavailable,
          'No Secret Service runs on this machine: start GNOME Keyring or KWallet, or ask for the secret with request_secret',
        );
      }
      throw validationFailed(`the Secret Service did not answer: ${stderr.trim().split('\n').at(-1) ?? 'failed'}`);
    }
    return parseGVariant(stdout);
  }
}

/**
 * Names an item as the macOS Keychain does: an item with a `server` is an internet password, as libsecret's network
 * schema stores one; the service is the first of `service`, `server` and the schema there is, else the label.
 */
export function secretServiceEntry(label: string, attributes: Record<string, string>): SecretServiceEntry {
  const service = attributes.service ?? attributes.server ?? attributes['xdg:schema'] ?? label;
  const account = attributes.account ?? attributes.username ?? attributes.user ?? '';
  return { item: { kind: attributes.server ? 'internet' : 'generic', service, account, label }, attributes };
}

/** Credential Manager's credential types the console reads: a generic one, and a Windows sign-in to a server. */
const CRED_TYPE = { generic: 1, domainPassword: 2, domainVisiblePassword: 4 } as const;

/**
 * Fixed text: the target and type of a read come in through env vars, never in the script. The list prints names and
 * types only; a read prints the blob as base64 and nothing else, for the daemon to decode.
 */
const CRED_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
public class OpsConsoleCredItem { public string TargetName { get; set; } public string UserName { get; set; } public int Type { get; set; } }
public static class OpsConsoleCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredEnumerateW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredEnumerate(string filter, uint flags, out uint count, out IntPtr credentials);
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr buffer);
  const int NotFound = 1168;
  public static List<OpsConsoleCredItem> List() {
    var items = new List<OpsConsoleCredItem>();
    uint count; IntPtr list;
    if (!CredEnumerate(null, 0, out count, out list)) {
      int code = Marshal.GetLastWin32Error();
      if (code == NotFound) return items;
      throw new Win32Exception(code);
    }
    try {
      for (int i = 0; i < count; i++) {
        var c = (CREDENTIAL)Marshal.PtrToStructure(Marshal.ReadIntPtr(list, i * IntPtr.Size), typeof(CREDENTIAL));
        items.Add(new OpsConsoleCredItem { TargetName = c.TargetName, UserName = c.UserName, Type = (int)c.Type });
      }
    } finally { CredFree(list); }
    return items;
  }
  public static byte[] Read(string target, uint type) {
    IntPtr found;
    if (!CredRead(target, type, 0, out found)) {
      int code = Marshal.GetLastWin32Error();
      if (code == NotFound) return null;
      throw new Win32Exception(code);
    }
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(found, typeof(CREDENTIAL));
      var blob = new byte[c.CredentialBlobSize];
      if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, blob, 0, (int)c.CredentialBlobSize);
      return blob;
    } finally { CredFree(found); }
  }
}
'@
if ($env:OPS_CONSOLE_CRED_TARGET) {
  $blob = [OpsConsoleCred]::Read($env:OPS_CONSOLE_CRED_TARGET, [uint32]$env:OPS_CONSOLE_CRED_TYPE)
  if ($null -eq $blob) { exit 3 }
  [Console]::Out.Write([Convert]::ToBase64String($blob))
} else {
  [Console]::Out.Write((ConvertTo-Json -Compress -InputObject @([OpsConsoleCred]::List())))
}
`;

/** CRED_SCRIPT's exit code when the target has no credential. */
const CRED_NOT_FOUND = 3;

const credListSchema = z.array(
  z.object({ TargetName: z.string().nullable(), UserName: z.string().nullable(), Type: z.number().int() }),
);

type CredentialEntry = { item: KeychainItem; type: number };

/**
 * Other apps' credentials in Windows Credential Manager, through `CredEnumerate` and `CredRead` in PowerShell. A
 * generic credential is a generic item, a Windows sign-in to a server an internet one; the service is the target.
 */
export class CredentialManagerKeychain implements LocalKeychain {
  constructor(
    private readonly run: RunTool = runTool,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  async items(filter: string): Promise<KeychainItem[]> {
    const found = (await this.entries()).map((entry) => entry.item).filter((item) => matches(item, filter));
    return found.slice(0, KEYCHAIN_ITEMS);
  }

  async read(wanted: Pick<KeychainItem, 'kind' | 'service' | 'account'>): Promise<string | null> {
    const entry = named(await this.entries(), wanted);
    if (!entry) return null;
    let stdout: string;
    try {
      stdout = await this.powershell(
        { OPS_CONSOLE_CRED_TARGET: entry.item.service, OPS_CONSOLE_CRED_TYPE: String(entry.type) },
        READ_MS,
      );
    } catch (error) {
      if (errorCode(error) === CRED_NOT_FOUND) return null;
      throw validationFailed(`Credential Manager did not hand over ${wanted.service}: failed`);
    }
    const blob = Buffer.from(stdout.trim(), 'base64');
    if (blob.length === 0 && entry.type === CRED_TYPE.domainPassword) {
      throw validationFailed(
        `Windows keeps the password of the sign-in ${wanted.service} from every program: ask with request_secret`,
      );
    }
    return decodeCredentialBlob(blob);
  }

  private async entries(): Promise<CredentialEntry[]> {
    let stdout: string;
    try {
      stdout = await this.powershell({}, LIST_MS);
    } catch {
      throw validationFailed('Credential Manager did not list its credentials: ask for the secret with request_secret');
    }
    const own = ownServices(this.env);
    return credListSchema
      .parse(JSON.parse(stdout.charCodeAt(0) === 0xfeff ? stdout.slice(1) : stdout))
      .flatMap((cred) => {
        const kind =
          cred.Type === CRED_TYPE.generic
            ? 'generic'
            : cred.Type === CRED_TYPE.domainPassword || cred.Type === CRED_TYPE.domainVisiblePassword
              ? 'internet'
              : null;
        const target = cred.TargetName ?? '';
        // `@napi-rs/keyring` names an item `<key>.<service>`, and a split value's parts `<key>#<n>.<service>`.
        const ours = [...own].some((service) => target.endsWith(`.${service}`));
        if (kind === null || target === '' || ours) return [];
        return [{ item: { kind, service: target, account: cred.UserName ?? '', label: target }, type: cred.Type }];
      });
  }

  /** Runs CRED_SCRIPT with `vars`, without PSModulePath, which pwsh would hand to Windows PowerShell 5.1. */
  private powershell(vars: Record<string, string>, timeout: number): Promise<string> {
    const env = Object.fromEntries(Object.entries(this.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'));
    const encoded = Buffer.from(CRED_SCRIPT, 'utf16le').toString('base64');
    return this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      env: { ...env, ...vars },
      timeout,
    });
  }
}

/**
 * A credential's blob as text. Credential Manager's own tools and most Windows programs store UTF-16LE; git's credential
 * manager and other ports store UTF-8. Text that decodes as UTF-8 and holds no NUL byte is UTF-8, as ASCII in UTF-16LE
 * always holds NULs; anything else whose UTF-16LE round-trips is UTF-16LE.
 */
export function decodeCredentialBlob(blob: Buffer): string {
  if (!blob.includes(0)) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(blob);
    } catch {
      // Not UTF-8: try UTF-16LE.
    }
  }
  if (blob.length % 2 === 0) {
    const text = blob.toString('utf16le');
    if (Buffer.from(text, 'utf16le').equals(blob)) {
      let end = text.length;
      while (end > 0 && text.charCodeAt(end - 1) === 0) end--;
      return text.slice(0, end);
    }
  }
  return blob.toString('utf8');
}

/** Other apps' saved passwords where this OS keeps them: the login Keychain, Credential Manager or the Secret Service. */
export function systemLocalKeychain(platform: string = process.platform): LocalKeychain {
  if (platform === 'darwin') return new SecurityCliKeychain();
  if (platform === 'win32') return new CredentialManagerKeychain();
  return new SecretServiceKeychain();
}
