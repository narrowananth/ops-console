import { createServer, type Socket } from 'node:net';
import { z } from 'zod';
import { engineCommand } from './remote-commands';
import type { Ssh } from './ssh';
import { readFailure, SshFailure, withRetries } from './ssh-failure';

/**
 * A stored env key `@door` holds the Server a Connection's MCP Server goes through, as JSON. The launcher opens a Server
 * door for it, and the server never gets this entry.
 */
export const DOOR_ENTRY = '@door';
/** Stands for the door's port in the MCP Server's args and env values. */
export const DOOR_PORT = '{{door_port}}';
/** Where a door listens. */
export const DOOR_HOST = '127.0.0.1';

const doorTargetSchema = z.object({
  server: z.string().min(1),
  /** As the Server reaches it; not used with a container. */
  host: z.string().min(1),
  port: z.number().int(),
  container: z.string().nullable(),
});

/** The database behind a Server door. */
export type DoorTarget = z.infer<typeof doorTargetSchema>;

export type Door = {
  port: number;
  /** Why the last program at the door got no connection; null once one did. */
  problem: () => string | null;
  close: () => Promise<void>;
};

/** The names an engine gives containers: safe in a command as they are. */
export const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

const INSPECT_MS = 20_000;

const networkSchema = z.object({
  Ports: z
    .record(z.string(), z.array(z.object({ HostIp: z.string().default(''), HostPort: z.string() })).nullable())
    .nullish(),
  IPAddress: z.string().nullish(),
  Networks: z.record(z.string(), z.object({ IPAddress: z.string().nullish() })).nullish(),
});

/** Where the Server reaches the container's port: the port it publishes first, else the container's own address. */
export function containerAddress(inspected: string, port: number): { host: string; port: number } | null {
  const [running, ...rest] = inspected.trim().split(' ');
  if (running !== 'true') return null;
  const network = networkSchema.parse(JSON.parse(rest.join(' ')));
  const published = network.Ports?.[`${port}/tcp`]?.[0];
  if (published) {
    const every = ['', '0.0.0.0', '::'].includes(published.HostIp);
    return { host: every ? '127.0.0.1' : published.HostIp, port: Number(published.HostPort) };
  }
  const own = [network.IPAddress, ...Object.values(network.Networks ?? {}).map((one) => one.IPAddress)].find(Boolean);
  // A container on the Server's own network has no address of its own.
  return { host: own ?? '127.0.0.1', port };
}

/** Why a door has no connection, as the check of a Connection shows it. */
export const doorProblem = (error: unknown): string =>
  error instanceof SshFailure ? `Server: ${error.message}` : String((error as Error).message ?? error);

/** Finds the database, and signs in to the Server first, so a failure there reads in its own words. */
async function locate(ssh: Ssh, target: DoorTarget): Promise<{ host: string; port: number }> {
  const run = (command: string) =>
    withRetries(() => ssh.run(target.server, { command, timeoutMs: INSPECT_MS }), { read: true });
  if (target.container === null) {
    await run(':');
    return target;
  }
  if (!CONTAINER_NAME.test(target.container)) throw new Error(`${target.container} is not a container name`);
  const format = '"{{.State.Running}} {{json .NetworkSettings}}"';
  const command = engineCommand(`inspect --type container --format ${format} ${target.container}`);
  const { stdout, stderr, exitCode } = await run(command);
  if (exitCode !== 0) throw new Error(stderr.trim().slice(0, 300) || `no container ${target.container}`);
  const address = containerAddress(stdout, target.port);
  if (address === null) throw new Error(`The container ${target.container} is not running.`);
  return address;
}

/** Carries one program's traffic to the database, until either side ends. */
async function carry(ssh: Ssh, target: DoorTarget, socket: Socket): Promise<void> {
  const { host, port } = await locate(ssh, target);
  if (socket.destroyed) return;
  const { child, cleanup } = await ssh.forward(target.server, host, port);
  let stderr = '';
  let answered = false;
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-20_000);
  });
  child.stdin.on('error', () => {});
  child.stdout.once('data', () => {
    answered = true;
  });
  // The program may have left while the call was prepared.
  if (socket.destroyed) child.kill();
  else socket.once('close', () => child.kill());
  socket.pipe(child.stdin);
  // The socket closes only once the reason is known: a program asks for it as soon as its connection ends.
  child.stdout.pipe(socket, { end: false });
  // ssh waits for this side to end too.
  child.stdout.once('end', () => child.stdin.end());
  const exitCode = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 0));
  }).finally(cleanup);
  if (answered || exitCode === 0) return;
  if (/open failed|forwarding (request )?failed|refused by peer/i.test(stderr)) {
    throw new Error(`Nothing answers at ${host}:${port} on the Server.`);
  }
  throw readFailure({ stdout: '', stderr, exitCode }, false) ?? new Error(stderr.trim().slice(0, 300));
}

/** Opens a Server door: a port on this machine's loopback whose traffic goes to the database over SSH. */
export async function openDoor(ssh: Ssh, target: DoorTarget): Promise<Door> {
  const sockets = new Set<Socket>();
  let problem: string | null = null;
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    carry(ssh, target, socket)
      .then(
        () => {
          problem = null;
        },
        (error: unknown) => {
          problem = doorProblem(error);
        },
      )
      .finally(() => socket.destroySoon());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, DOOR_HOST, resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the Server door has no port');
  return {
    port: address.port,
    problem: () => problem,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

/** A door for a check: SSH signs in first, so a Server that cannot be reached throws at once. */
export async function openCheckedDoor(ssh: Ssh, target: DoorTarget): Promise<Door> {
  await locate(ssh, target);
  return openDoor(ssh, target);
}

/** The door an MCP Server's stored env asks for; null for one that goes through no Server. */
export function doorIn(env: Record<string, string>): DoorTarget | null {
  const entry = env[DOOR_ENTRY];
  return entry === undefined ? null : doorTargetSchema.parse(JSON.parse(entry));
}

/** The env and args with the door's port filled in, and its entry gone. */
export function throughDoor(
  { [DOOR_ENTRY]: _entry, ...env }: Record<string, string>,
  args: string[],
  port: number,
): { env: Record<string, string>; args: string[] } {
  const fill = (value: string) => value.replaceAll(DOOR_PORT, String(port));
  return {
    env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, fill(value)])),
    args: args.map(fill),
  };
}
