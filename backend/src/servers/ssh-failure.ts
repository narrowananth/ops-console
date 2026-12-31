/** Why a call to a Server failed, read from what `ssh` said. */
export enum FailureKind {
  /** No such host, or no route to it. */
  Unreachable = 'unreachable',
  Refused = 'refused',
  Timeout = 'timeout',
  Auth = 'auth',
  /** The private key is missing, unreadable or its passphrase is wrong. */
  Key = 'key',
  /** No host key is trusted yet. */
  Untrusted = 'untrusted',
  /** The machine shows another host key than the trusted one. */
  Changed = 'changed',
  /** The proxy command or jump host of `~/.ssh/config` failed. */
  Proxy = 'proxy',
  /** The line went away during the call. */
  Dropped = 'dropped',
  /** This machine has no `ssh` program. */
  NoSsh = 'no_ssh',
}

/** A finished `ssh` call: what the command printed and how it ended. */
export type Output = { stdout: string; stderr: string; exitCode: number };

export class SshFailure extends Error {
  /** How many times it was tried. */
  attempts = 1;

  constructor(
    readonly kind: FailureKind,
    message: string,
    /** Whether the command may have started on the Server. */
    readonly began: boolean,
    readonly output: Output | null = null,
  ) {
    super(message);
  }
}

const WORDS: Record<FailureKind, string> = {
  [FailureKind.Unreachable]: 'No machine answers at this address. Check the address, and that this machine is online.',
  [FailureKind.Refused]:
    'The machine answered, but nothing accepts SSH on this port. Check the port, and that SSH is running there.',
  [FailureKind.Timeout]: 'The machine did not answer in time. It may be off, asleep or behind a firewall.',
  [FailureKind.Auth]: 'The machine refused the sign-in. Check the user, and the key or password.',
  [FailureKind.Key]: 'The private key cannot be used: it is missing, not a private key, or its passphrase is wrong.',
  [FailureKind.Untrusted]: 'Trust its fingerprint first',
  [FailureKind.Changed]:
    'The fingerprint is not the one you trusted. The machine was set up again, or another machine answers at this address.',
  [FailureKind.Proxy]:
    'The proxy this address goes through failed. Check its ProxyCommand or ProxyJump and its sign-in.',
  [FailureKind.Dropped]: 'The connection dropped during the call.',
  [FailureKind.NoSsh]: 'This machine has no ssh program. Install OpenSSH and try again.',
};

/** The failure of `kind` in the operator's words; `said` is the line of `ssh` or the proxy that tells more. */
export function sshFailure(kind: FailureKind, began: boolean, said?: string): SshFailure {
  return new SshFailure(kind, said ? `${WORDS[kind]} (${said.slice(0, 300)})` : WORDS[kind], began);
}

/** The end of a line that was up: `ssh` prints these itself, after the command has started. */
const DROPPED =
  /^(client_loop: send disconnect|Timeout, server .* not responding|Connection to .* closed by remote host|Read from remote host .*:|mux_client_\w+: (read|write) .*failed|Connection (closed|reset) by )/m;

const lastLine = (text: string): string | undefined =>
  text
    .split('\n')
    .map((line) => line.trim())
    .findLast((line) => line !== '');

/** Reads an `ssh` that ended before the command started. */
function beforeTheCommand(stderr: string): SshFailure {
  const said = (pattern: RegExp) => pattern.exec(stderr);
  // First, since a jump host's own key trouble reads like the Server's. `ssh` adds this line only when the proxy ended.
  if (said(/\bUNKNOWN port \d+/)) {
    const proxy = lastLine(stderr.replace(/^(kex_exchange_identification: .*|.*\bUNKNOWN port \d+.*)$/gm, ''));
    return sshFailure(FailureKind.Proxy, false, proxy);
  }
  if (said(/REMOTE HOST IDENTIFICATION HAS CHANGED|^Host key for .* has changed/m)) {
    return sshFailure(FailureKind.Changed, false);
  }
  if (said(/^(No .* host key is known for|Host key verification failed)/m)) {
    return sshFailure(FailureKind.Untrusted, false);
  }
  if (said(/^ssh: Could not resolve hostname/m)) return sshFailure(FailureKind.Unreachable, false);
  const connect = said(/^ssh: connect to host .*: (.+)$/m)?.[1];
  if (connect !== undefined) {
    if (/refused/i.test(connect)) return sshFailure(FailureKind.Refused, false);
    if (/timed out/i.test(connect)) return sshFailure(FailureKind.Timeout, false);
    return sshFailure(FailureKind.Unreachable, false, connect.trim());
  }
  if (said(/^Connection timed out during banner exchange|^Connection to .* timed out/m)) {
    return sshFailure(FailureKind.Timeout, false);
  }
  if (said(/Permission denied|Too many authentication failures|No supported authentication methods/)) {
    const key = said(
      /^(Load key .*|no such identity: .*|Warning: Identity file .* not accessible.*|.*bad permissions.*)$/m,
    );
    return key ? sshFailure(FailureKind.Key, false, key[0].trim()) : sshFailure(FailureKind.Auth, false);
  }
  if (said(/^(kex_exchange_identification|ssh_exchange_identification|Connection (closed|reset) by)/m)) {
    return sshFailure(FailureKind.Refused, false, 'the connection closed before the sign-in');
  }
  // Nothing known: `ssh`'s own last words are all there is. `began` keeps it from being tried again.
  return new SshFailure(
    FailureKind.Unreachable,
    `ssh failed: ${lastLine(stderr)?.slice(0, 300) ?? 'no reason given'}`,
    true,
  );
}

/**
 * Why a call failed, or null when it did not: the command's own exit code is an answer, and only 255 is `ssh`'s.
 * `began` says whether the command was seen to start; `stderr` then holds only what came after. It is null when nothing
 * would have told: a line that dropped then counts as one that dropped during the command.
 */
export function readFailure(output: Output, began: boolean | null): SshFailure | null {
  if (output.exitCode !== 255) return null;
  const dropped = began !== false && DROPPED.test(output.stderr) && !/\bUNKNOWN port \d+/.test(output.stderr);
  if (dropped) return new SshFailure(FailureKind.Dropped, WORDS[FailureKind.Dropped], true, output);
  return began ? null : beforeTheCommand(output.stderr);
}

/** The kinds that clear by themselves. */
const PASSING = new Set([FailureKind.Unreachable, FailureKind.Refused, FailureKind.Timeout]);

const RETRY_AFTER_MS = [3_000, 6_000];

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Tries `work` again only when it failed before the command started and the reason clears by itself. A read, which does
 * nothing twice, is also tried again when the line dropped. The last failure says how many attempts were made.
 */
export async function withRetries<T>(
  work: () => Promise<T>,
  options: { read: boolean; wait?: (ms: number) => Promise<void> },
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof SshFailure)) throw error;
      const again = (PASSING.has(error.kind) && !error.began) || (options.read && error.kind === FailureKind.Dropped);
      const wait = RETRY_AFTER_MS[attempt - 1];
      if (!again || wait === undefined) {
        error.attempts = attempt;
        if (attempt > 1) error.message += ` Tried ${attempt} times.`;
        throw error;
      }
      await (options.wait ?? pause)(wait);
    }
  }
}
