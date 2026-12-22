import {
  type Environment,
  environmentSchema,
  LAUNCH_MARKER,
  type LinkedEnvironment,
  LinkKind,
  linkedEnvironmentSchema,
  type Runtime,
} from '@ops-console/shared';
import { z } from 'zod';
import { call } from './remote';

const ENVIRONMENT_USAGE = `Usage: ops-console environment [<command>]

  (none)                         This machine's Environment and its Linked environments
  name <label> | name --reset    Name this machine, or go back to its own computer name
  link ssh <host> [--user <u>] [--port <n>] [--no-install] [--label <l>]
                                 Start Ops Console on an SSH host (an alias from ~/.ssh/config or a host name)
  link wsl <distro> [--no-install] [--label <l>]
                                 Start Ops Console in a WSL distribution (Windows)
  link console <pairing-link> [--label <l>]
                                 Link another console by the pairing link it made (ops-console pair there)
  reconnect <id-or-label>        Try a Linked environment again now
  unlink <id-or-label>           Remove a Linked environment`;

/** The value after `flag`, or undefined. */
function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

/** The words before the first flag. */
function words(args: string[]): string[] {
  const end = args.findIndex((arg) => arg.startsWith('--'));
  return end === -1 ? args : args.slice(0, end);
}

function printEnvironment(environment: Environment): void {
  console.log(
    [
      `label      ${environment.label}${environment.label_set ? '' : ' (the machine name)'}`,
      `id         ${environment.id}`,
      `machine    ${environment.machine_kind}, ${environment.platform}`,
      `version    ${environment.version}`,
    ].join('\n'),
  );
}

function linkRow(link: LinkedEnvironment): string {
  const where =
    link.target.kind === LinkKind.Ssh
      ? `ssh ${link.target.user ? `${link.target.user}@` : ''}${link.target.host}${link.target.port ? `:${link.target.port}` : ''}`
      : link.target.kind === LinkKind.Wsl
        ? `wsl ${link.target.distro}`
        : `console ${link.target.url}`;
  const extra = [
    link.outdated ? `runs ${link.remote_version}` : null,
    link.verification_code ? `approve code ${link.verification_code} there` : null,
    link.error,
  ].filter(Boolean);
  return `  ${link.label.padEnd(20)} ${link.state.padEnd(22)} ${where}${extra.length ? `  (${extra.join('; ')})` : ''}  ${link.id}`;
}

/** A Linked environment by its id or its label, case aside. */
function find(links: LinkedEnvironment[], query: string): LinkedEnvironment | string {
  const exact = links.find((link) => link.id === query);
  if (exact) return exact;
  const named = links.filter((link) => link.label.toLowerCase() === query.toLowerCase());
  if (named.length === 1) return named[0] as LinkedEnvironment;
  return named.length === 0 ? `No Linked environment is named ${query}.` : `Several are named ${query}: give its id.`;
}

/**
 * `environment`: shows this machine's Environment and its Linked environments; names this machine; links another over
 * SSH, WSL or a pairing link; reconnects or removes one.
 */
export async function environment(runtime: Runtime, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === undefined) {
    const [own, links] = await Promise.all([
      call(runtime, 'GET', '/environment', environmentSchema),
      call(runtime, 'GET', '/environments', z.array(linkedEnvironmentSchema)),
    ]);
    if (!own.ok || !links.ok) {
      console.error(`The Environment could not be read: ${!own.ok ? own.message : links.ok ? '' : links.message}`);
      return 1;
    }
    printEnvironment(own.data);
    console.log(
      links.data.length === 0 ? 'linked     (none)' : `linked\n${links.data.map((link) => linkRow(link)).join('\n')}`,
    );
    return 0;
  }
  if (command === 'name') {
    const reset = rest.includes('--reset');
    const label = words(rest).join(' ').trim();
    if (reset === (label !== '')) {
      console.error('Usage: ops-console environment name <label> | name --reset');
      return 2;
    }
    const named = await call(runtime, 'PATCH', '/environment', environmentSchema, { label: reset ? null : label });
    if (!named.ok) {
      console.error(`The Environment was not renamed: ${named.message}`);
      return 1;
    }
    printEnvironment(named.data);
    return 0;
  }
  if (command === 'link') {
    const [kind, target] = words(rest);
    const label = flag(rest, '--label');
    const install = !rest.includes('--no-install');
    let body: Record<string, unknown>;
    if (kind === 'ssh' && target) {
      const port = flag(rest, '--port');
      if (port !== undefined && !/^\d+$/.test(port)) {
        console.error('--port takes a port number.');
        return 2;
      }
      body = {
        kind: LinkKind.Ssh,
        host: target,
        user: flag(rest, '--user') ?? null,
        port: port === undefined ? null : Number(port),
        install,
      };
    } else if (kind === 'wsl' && target) {
      body = { kind: LinkKind.Wsl, distro: target, install };
    } else if (kind === 'console' && target) {
      body = { kind: LinkKind.Console, link: target };
    } else {
      console.error(ENVIRONMENT_USAGE);
      return 2;
    }
    const made = await call(runtime, 'POST', '/environments', linkedEnvironmentSchema, {
      ...body,
      ...(label === undefined ? {} : { label }),
    });
    if (!made.ok) {
      console.error(`Not linked: ${made.message}`);
      return 1;
    }
    console.log(`Linked ${made.data.label}: ${made.data.state}. Follow it with ops-console environment.`);
    return 0;
  }
  if ((command === 'unlink' || command === 'reconnect') && rest[0] !== undefined) {
    const links = await call(runtime, 'GET', '/environments', z.array(linkedEnvironmentSchema));
    if (!links.ok) {
      console.error(`The Linked environments could not be read: ${links.message}`);
      return 1;
    }
    const link = find(links.data, rest.join(' '));
    if (typeof link === 'string') {
      console.error(link);
      return 1;
    }
    const path = `/environments/${encodeURIComponent(link.id)}`;
    const done =
      command === 'unlink'
        ? await call(runtime, 'DELETE', path, null)
        : await call(runtime, 'POST', `${path}/reconnect`, linkedEnvironmentSchema);
    if (!done.ok) {
      console.error(`${link.label}: ${done.message}`);
      return 1;
    }
    console.log(command === 'unlink' ? `Unlinked ${link.label}.` : `Reconnecting ${link.label}.`);
    return 0;
  }
  console.error(ENVIRONMENT_USAGE);
  return 2;
}

export type SshHelperDeps = {
  /** The running daemon, waiting up to `patienceMs` for a busy one. */
  running(patienceMs: number): Promise<Runtime | null>;
  /** Starts the service and waits until it answers; 0 when it does. */
  start(): Promise<number>;
  /** True while an update replaces the install. */
  updating(): boolean;
  print(line: string): void;
};

/**
 * `__ssh-helper launch`: what another console runs here over SSH or in WSL. Starts this console when it is not running,
 * then prints one marked line with the port and token the linking console reaches through its tunnel. Every failure is a
 * marked line too, with a code the linking console explains.
 */
export async function sshHelper(args: string[], deps: SshHelperDeps): Promise<number> {
  const say = (value: unknown) => deps.print(`${LAUNCH_MARKER}${JSON.stringify(value)}`);
  if (args[0] !== 'launch') {
    deps.print('Usage: ops-console __ssh-helper launch (run by another console over SSH or WSL)');
    return 2;
  }
  if (deps.updating()) {
    say({ error: 'updating' });
    return 0;
  }
  let running = await deps.running(15_000);
  if (!running) {
    const code = await deps.start();
    running = code === 0 ? await deps.running(15_000) : null;
  }
  if (!running) {
    say({ error: 'not_started' });
    return 0;
  }
  say({ port: running.port, token: running.token, version: running.version });
  return 0;
}
