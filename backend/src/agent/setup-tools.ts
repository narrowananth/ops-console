import { tool } from '@anthropic-ai/claude-agent-sdk';
import {
  AccessLevel,
  CONNECTION_CATALOG,
  ConnectorId,
  ContainerAction,
  connectionTypeSchema,
  createConnectionSchema,
  createServerSchema,
  ServerAuth,
  UpdateAction,
  updateServerSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { validationFailed } from '../common/errors';
import { CONSOLE_TOOLS_SERVER, guarded, text } from './session-tools';

const secret = z
  .string()
  .min(1)
  .optional()
  .describe('A `{{secret:<n>}}` placeholder, or a secret the operator already wrote in the chat');

const connectionFields = {
  type: connectionTypeSchema,
  config: z
    .record(z.string(), z.unknown())
    .describe("The type's non-secret fields, such as host, port, database, user"),
  secret,
  server: z
    .string()
    .optional()
    .describe(
      'The Server the database is reached through, as list_servers names it. host and port are then the ones that Server reaches it at',
    ),
  container: z
    .string()
    .optional()
    .describe(
      "The database's container on that Server. Its address is looked up at each use, and the console reads its user, database and password itself: give only what differs",
    ),
};

/** A tool answers within the Session's own limits, so a command does not run longer than this. */
const RUN_LIMIT_S = 600;

const serverFields = {
  address: createServerSchema.shape.address.describe('A host name, an IP address, or a Host from ~/.ssh/config'),
  port: createServerSchema.shape.port,
  user: createServerSchema.shape.user,
  auth: z
    .enum(ServerAuth)
    .optional()
    .describe(
      "agent (the default): the operator's own SSH config, agent and keys. key_file: a key file by path. key: a pasted private key. password",
    ),
  key_path: createServerSchema.shape.key_path.describe('For key_file: absolute, or from ~/'),
  secret: secret.describe('For password or key: a `{{secret:<n>}}` placeholder, or what the operator already wrote'),
  passphrase: secret.describe("The key's passphrase, as a `{{secret:<n>}}` placeholder"),
  admin_password: secret.describe(
    "What sudo asks the Server's user for, as a `{{secret:<n>}}` placeholder. Left out: the password it signs in with, where it has one",
  ),
};

const check = z
  .boolean()
  .optional()
  .describe(
    'true (the default): run one read with these settings first and store them only when it succeeds. false: store them at once, unchecked.',
  );

/** What each of the Setup tools takes. */
const setupToolSchemas = {
  test_connection: z.object(connectionFields),
  save_connection: z.object({
    name: createConnectionSchema.shape.name,
    access: z
      .enum(AccessLevel)
      .optional()
      .describe('Only when the operator names one. Left out: read where the type offers it, else none'),
    ...connectionFields,
    check,
  }),
  update_connection: z.object({
    name: z.string().describe('The Connection to change, as list_connections names it'),
    rename: createConnectionSchema.shape.name.optional(),
    config: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Only the fields that change, such as host or user; the rest stay'),
    access: z.enum(AccessLevel).optional(),
    secret,
    server: z.string().nullable().optional().describe('Go through this Server; null to connect directly again'),
    container: z.string().nullable().optional(),
    check,
  }),
  delete_connection: z.object({ name: z.string() }),
  check_connection: z.object({ name: z.string() }),
  find_local_databases: z.object({}),
  connect_connector: z.object({ id: z.enum(ConnectorId) }),
  authenticate_mcp_server: z.object({ name: z.string() }),
  request_secret: z.object({
    label: z.string().min(1).describe('What the secret is, such as "Postgres password for orders"'),
  }),
  list_connections: z.object({}),
  list_mcp_servers: z.object({}),
  read_local_file: z.object({
    path: z.string().describe('Absolute, or starting at the home folder: `~/.pgpass`'),
    pick: z
      .array(z.string())
      .optional()
      .describe('Keys down to the part of a JSON file to return: `["mcpServers"]` from `~/.claude.json`'),
  }),
  list_local_folder: z.object({ path: z.string().describe('Absolute, or starting at the home folder: `~/Library`') }),
  fetch_url: z.object({ url: z.string() }),
  list_keychain_items: z.object({ filter: z.string().describe('Part of the name, such as "TablePlus" or a host') }),
  read_keychain_secret: z.object({
    kind: z.enum(['generic', 'internet']).optional(),
    service: z.string(),
    account: z.string().optional(),
  }),
  add_mcp_server: z.object({
    name: z.string(),
    url: z.string(),
    transport: z.enum(['http', 'sse']).optional(),
    headers: z
      .record(z.string(), z.string())
      .optional()
      .describe('Such as Authorization; a secret goes in as its `{{secret:<n>}}`'),
  }),
  list_servers: z.object({}),
  save_server: z.object({
    name: createServerSchema.shape.name,
    ...serverFields,
    access: z.enum(AccessLevel).optional().describe('Only when the operator names one. Left out: write'),
  }),
  update_server: z.object({
    name: z.string().describe('The Server to change, as list_servers names it'),
    rename: createServerSchema.shape.name.optional(),
    ...serverFields,
    address: updateServerSchema.shape.address,
    access: z.enum(AccessLevel).optional(),
  }),
  delete_server: z.object({ name: z.string() }),
  trust_server: z.object({
    name: z.string(),
    fingerprint: z.string().describe('The seen_fingerprint the operator said yes to'),
  }),
  check_server: z.object({ name: z.string() }),
  server_workloads: z.object({ name: z.string().describe('The Server, as list_servers names it') }),
  server_run: z.object({
    name: z.string().describe('The Server, as list_servers names it'),
    command: z.string().min(1).describe("Run by the login shell of the Server's user, with nothing on its input"),
    timeout_s: z.number().int().min(1).max(RUN_LIMIT_S).optional().describe('60 unless set'),
  }),
  server_restart: z.object({ name: z.string().describe('The Server, as list_servers names it') }),
  server_updates: z.object({ name: z.string().describe('The Server, as list_servers names it') }),
  server_install_updates: z.object({
    name: z.string().describe('The Server, as list_servers names it'),
    action: z
      .enum(UpdateAction)
      .optional()
      .describe('install (the default): every waiting update. refresh: only ask the sources what is new'),
  }),
  server_container: z.object({
    name: z.string().describe('The Server, as list_servers names it'),
    container: z.string(),
    action: z.enum(['logs', ...Object.values(ContainerAction)]),
    lines: z
      .number()
      .int()
      .min(1)
      .max(5_000)
      .optional()
      .describe('For logs: how many of the last lines; 200 unless set'),
  }),
} as const;

export type SetupToolName = keyof typeof setupToolSchemas;

const SETUP_TOOL_NAMES = Object.keys(setupToolSchemas) as SetupToolName[];

/** One call of one tool, its input already checked. */
export type SetupCall = {
  [Name in SetupToolName]: { tool: Name; input: z.infer<(typeof setupToolSchemas)[Name]> };
}[SetupToolName];

/** The tool's name as Claude Code reports it, and the name back from it; undefined for any other tool. */
export const setupToolId = (name: SetupToolName): string => `mcp__${CONSOLE_TOOLS_SERVER}__${name}`;

export function setupToolOf(toolName: string): SetupToolName | undefined {
  return SETUP_TOOL_NAMES.find((name) => setupToolId(name) === toolName);
}

/** The call a tool name and its raw input make, or why the input is wrong. */
export function parseSetupCall(name: SetupToolName, input: unknown): { call: SetupCall } | { error: string } {
  const parsed = setupToolSchemas[name].safeParse(input);
  if (!parsed.success) {
    const where = parsed.error.issues.map((issue) => issue.path.join('.') || 'input').join(', ');
    return { error: `${name} was not given valid input (${where}).` };
  }
  return { call: { tool: name, input: parsed.data } as SetupCall };
}

/** What the Action Log row records. It holds no secret. */
export type ToolPlan = {
  /** Where the call reaches, for the Action Log. */
  target: string;
  /** The Action Log's command text. */
  command: string;
};

/** What the Setup tools call. The Setup tools module provides it. */
export interface SetupTools {
  /** Whether this Session's chat gets the tools. */
  offers(sessionId: string): boolean;
  /** Says what the call will do, for its Action Log row. Throws an `ApiError` when it cannot run. */
  plan(sessionId: string, call: SetupCall): ToolPlan;
  /** Runs the call. A secret in the answer is a `{{secret:<n>}}` placeholder: only the daemon holds the value. */
  run(sessionId: string, call: SetupCall, signal: AbortSignal | undefined): Promise<unknown>;
  /** Keeps a secret the operator typed in a Masked field for the Session; returns its `{{secret:<n>}}` placeholder. */
  keepSecret(sessionId: string, value: string): string;
}

/** Where database apps keep their saved connections on each OS, for the agent to look when the operator names none. */
const PLACES: Record<'darwin' | 'linux' | 'win32', string> = {
  darwin:
    "- Places worth a look on macOS when the operator names none: TablePro (~/Library/Application Support/TablePro/connections.json), TablePlus, DBeaver (~/Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json), DataGrip, pgAdmin, MongoDB Compass, RedisInsight, ~/.pgpass, ~/.my.cnf, and .env or docker-compose.yml files in the operator's projects.",
  linux:
    "- Places worth a look on Linux when the operator names none: DBeaver (~/.local/share/DBeaverData/workspace6/General/.dbeaver/data-sources.json, or under ~/.config/DBeaverData), DataGrip (~/.config/JetBrains), pgAdmin (~/.pgadmin), MongoDB Compass (~/.config/MongoDB Compass), RedisInsight, ~/.pgpass, ~/.my.cnf, and .env or docker-compose.yml files in the operator's projects.",
  win32:
    "- Places worth a look on Windows when the operator names none: DBeaver (%APPDATA%\\DBeaverData\\workspace6\\General\\.dbeaver\\data-sources.json), TablePlus, DataGrip (%APPDATA%\\JetBrains), pgAdmin (%APPDATA%\\pgAdmin), MongoDB Compass (%APPDATA%\\MongoDB Compass), RedisInsight, %APPDATA%\\postgresql\\pgpass.conf, and .env or docker-compose.yml files in the operator's projects.",
};

/** Where other apps keep saved passwords on each OS, and who may be asked when one is read. */
const KEYCHAIN_STORE: Record<'darwin' | 'linux' | 'win32', { store: string; asks: string }> = {
  darwin: { store: 'the macOS Keychain', asks: 'after macOS asks the operator to allow it' },
  linux: {
    store: 'the Secret Service (GNOME Keyring or KWallet)',
    asks: 'after the operator unlocks the keyring when it is locked',
  },
  win32: { store: 'Windows Credential Manager', asks: 'without a prompt' },
};

function keychainImport(os: 'darwin' | 'linux' | 'win32'): string {
  const { store, asks } = KEYCHAIN_STORE[os];
  return `- Many apps keep passwords in ${store}. list_keychain_items finds items by name without their secrets; read_keychain_secret returns one as a placeholder ${asks}. A placeholder is the value of the field it stands in: use it as a password only when that field holds the password. When neither holds one, ask with request_secret, once for Connections that share a user and host, and say in the label where you looked.`;
}

/** One line per catalog entry: its fields, its secret, the Access Levels it allows and why, and its note. */
function typeLines(): string {
  return CONNECTION_CATALOG.map((entry) => {
    const secret =
      entry.secret.holds === 'none'
        ? 'none'
        : `${entry.secret.label.toLowerCase()}${entry.secret.required ? '' : ', optional'}`;
    const access = `Access Levels ${entry.access.join(', ')}${entry.accessNote ? ` (${entry.accessNote})` : ''}`;
    const fields = entry.fields.map((field) => field.key).join(', ');
    return `  - ${entry.id} (${entry.name}): config ${fields}; secret: ${secret}; ${access}.${entry.agentNote ? ` ${entry.agentNote}` : ''}`;
  }).join('\n');
}

/** The connection URL schemes the catalog reads, such as `postgres://`. */
function urlSchemes(): string {
  return CONNECTION_CATALOG.flatMap((entry) => entry.url?.schemes ?? [])
    .map((scheme) => `${scheme}://`)
    .join(', ');
}

/**
 * What the agent is told about the Setup tools, after its Session's instructions, for the OS the daemon runs on. A run
 * that has the tools gets it; no other run does.
 */
export function setupInstructions(platform: string = process.platform): string {
  const os = platform === 'darwin' || platform === 'win32' ? platform : 'linux';
  return `You also set up and look after the operator's database Connections, remote MCP Servers and Connectors with the ops-console tools. The console has no Connections page: you save every Connection yourself. You set up the operator's Servers too, and work on them.
- Save a database as soon as you have it, without asking first: when the operator gives a database URL, credentials or a file in this Session, and when you find one yourself (find_local_databases, a .env or docker-compose.yml file, an app's config). Work out the type, its config fields (host, port, database, user) and a name from what you have, and call save_connection with check on. Ask only for what you cannot work out; a missing password goes through request_secret. The types:
${typeLines()}
- Pass access only when the operator names an Access Level. Left out, a new Connection gets the most restrictive level its type offers that still lets you read: read where the type offers it, else none.
- Call list_connections first. A save of a database that is a Connection already (same type, host, port and database) changes that Connection and adds no second one, whatever name you pass. For a change or a delete, pick the Connection by the name, host or database the operator gives, and ask only when two match.
- save_connection and update_connection check first by default: the console runs one read with the settings and stores them in the Keychain only when it succeeds. A failed check stores nothing, and a changed Connection keeps its old settings; tell the operator why it failed and what to change. When the operator asks to store without a check, or the database cannot be reached from this machine, pass check: false and it is stored at once. A rename or an Access Level change alone is stored at once, and a Connection of a type with no MCP server, which has nothing to check with, is stored unchecked. test_connection only tries settings and stores nothing.
- delete_connection removes the Connection, its Keychain item and its MCP Server. check_connection runs a saved Connection's check again and records its status. When a Connection's tools fail with a sign-in or connection error, call check_connection, tell the operator what failed, and offer to change it.
- A Connection you save or change reaches the operator's next message, not this one.
- A secret from a file, a page, a Keychain item or a masked field reaches you only as {{secret:<n>}}. Pass the placeholder on as it is, in the secret field. Never ask the operator to paste or type a password, token or key into the chat: call request_secret, which shows a masked field in this Session, and use the placeholder it returns. You never see the value. When the operator already wrote one in the chat, pass it on as it is.
- find_local_databases lists databases on this machine, in Docker or installed, that are not Connections yet. To import what is already set up on this machine or at a URL: call list_connections and list_mcp_servers first and skip a name the console has. read_local_file and list_local_folder read any path the operator can; fetch_url reads an http or https page. Secrets in what they return are already placeholders. For a big JSON file pass pick, the keys down to the part you need: ["mcpServers"] from ~/.claude.json.
${PLACES[os]}
${keychainImport(os)}
- Save each database you found one at a time, as above, then say what you saved and which failed their check and why. For MCP Servers you found, list them and ask which to bring in. Keep each source's name with every character other than a letter, digit, dot, dash or underscore made a dash.
- A database URL (${urlSchemes()}) gives the type, host, port, database and user. An MCP Server URL (https://.../mcp) is added with add_mcp_server, then signed in with authenticate_mcp_server. The operator finishes a sign-in in the browser.
- A Server is a machine the console reaches over SSH. The operator adds one on the Servers page or by asking you: save_server takes the name, the address and how to sign in. Leave auth out when \`ssh <address>\` already works on this machine; ask for a password or passphrase with request_secret.
- A new Server waits for its fingerprint. Show the operator the seen_fingerprint that save_server or check_server returns and ask whether it is the one of their Server. Call trust_server only after they say yes. When a check says the fingerprint changed, say so and do the same; never trust one on your own.
- To answer a question about a Server ("why is the app slow?"), call check_server for its CPU, memory, disk, busiest programs and containers, server_workloads for its Kubernetes, Terraform, services, PM2 apps and open ports, then server_run and server_container for the rest. Act on a Server only with these tools, not with ssh in the shell. The Access Level says what you may do there: write is everything, read is check_server, server_workloads, server_updates and container logs, none is nothing.
- server_run runs as the Server's user. Put sudo, without -n, before what takes an administrator: the console answers its password prompt, so run the command yourself and do not hand it to the operator. When sudo says it has no password or the wrong one, ask for it with request_secret, pass it to update_server as admin_password, read admin in the answer, and run the command again. On Windows a command runs as an administrator when the user is one.
- Restart a Server with server_restart, which waits until it is back, and not with a reboot command. Update its packages, system and kernel with server_updates and server_install_updates, whatever its system; the install goes on by itself when your call ends. Neither moves a Linux machine to the next release of its distribution. Tell the operator when a restart is needed, and restart only when they asked for it or say yes, and never while an install runs: everything on the machine stops meanwhile.
- A database on a Server becomes a Connection with save_connection and server, the Server's name. For one in a container pass container too and an empty config: the console reads the port, user, database and password from the container itself, so never print them with server_run. Give only what the operator says is different. Without a container, host and port are the ones the Server itself reaches it at, usually 127.0.0.1.`;
}

export const SETUP_INSTRUCTIONS = setupInstructions();

const DESCRIPTIONS: Record<SetupToolName, string> = {
  test_connection: 'Starts the database server with the given secret and runs one read. Stores nothing.',
  save_connection:
    'Saves a Connection: the secret in the Keychain, the rest in the console, and its MCP Server. Checks first unless check is false; a failed check stores nothing. When a Connection already reaches the same database (type, host, port and database), changes that one instead. Fails if the name belongs to a Connection to another database.',
  update_connection:
    'Changes a Connection by name: rename, config fields, Access Level or a new secret. Checks the changed settings first unless check is false; a failed check changes nothing.',
  delete_connection: 'Deletes a Connection by name: its Keychain item, its settings and its MCP Server.',
  check_connection: "Runs a saved Connection's check again and records its status and why it failed.",
  find_local_databases:
    'Finds databases on this machine, in Docker or installed, that are not Connections yet: type, host, port and where it was found.',
  connect_connector:
    'Starts the sign-in of a Connector. The operator finishes it in the browser. Answers with the one-time code and page when the sign-in shows one: give both to the operator.',
  authenticate_mcp_server:
    'Starts the browser sign-in of a registered MCP Server. The operator finishes it in the browser.',
  request_secret:
    'Asks the operator for a secret in a masked field in this Session. Returns the `{{secret:<n>}}` placeholder to pass on as a secret. You never see the value. Use it instead of asking the operator to type a password into the chat.',
  list_connections:
    'The Connections the console has: name, type, Access Level, non-secret config, and the status of the last check with why it failed.',
  list_mcp_servers:
    'The MCP Servers the console has, from every account and Repo: name, scope, transport and URL. No headers.',
  read_local_file:
    "Reads a text file on the operator's machine, up to 512 KB. Secrets in it come back as `{{secret:<n>}}`. For a big JSON file, `pick` returns one part of it, from a file of any size.",
  list_local_folder: "Lists a folder on the operator's machine: each entry's name, kind and size.",
  fetch_url: 'Fetches an http or https page as text, up to 1 MB. Secrets in it come back as `{{secret:<n>}}`.',
  list_keychain_items:
    "Finds other apps' saved passwords by service, account or label: the macOS Keychain, the Secret Service on Linux, Credential Manager on Windows. Never returns a secret.",
  read_keychain_secret:
    "Reads one item's secret from the OS's password store, after the OS asks the operator when it does. Returns its `{{secret:<n>}}` placeholder.",
  add_mcp_server:
    'Registers a remote MCP Server by URL for every account. Start its sign-in with authenticate_mcp_server.',
  list_servers:
    'The Servers the console has: name, address, sign-in kind, Access Level, fingerprint, status and why the last check failed.',
  save_server:
    'Adds a Server the console reaches over SSH, its passwords or key in the Keychain, and reads its fingerprint. It is stored even when it does not answer; the status says why. The operator must agree to the fingerprint before anything runs on it.',
  update_server:
    'Changes a Server by name: rename, address, port, user, sign-in, administrator password or Access Level. A new address or port has a new fingerprint to trust.',
  delete_server: 'Deletes a Server by name, with its Keychain items. Refused while a Connection goes through it.',
  trust_server:
    'Trusts the fingerprint a Server showed, then signs in. Only after the operator said yes to that fingerprint in this Session.',
  check_server:
    'Signs in to a Server and reads its CPU, memory, disks, busiest programs, waiting updates, failed services and containers. Records its status.',
  server_workloads:
    'Reads what else runs on a Server: Kubernetes nodes, workloads and pods, Terraform folders, services, PM2 apps, listening ports and installed tools.',
  server_run:
    "Runs a shell command on a Server and returns its exit code and the end of its output. sudo in it gets the administrator password the console has. Needs the Server's Access Level to be write.",
  server_restart:
    'Restarts a Server and waits up to 5 minutes until it answers again. Everything on it stops meanwhile. Needs write.',
  server_updates:
    'Lists the package, system and kernel updates that wait on a Server, whether it needs a restart, and the last install with the end of its log. Needs read.',
  server_install_updates:
    'Installs every waiting package, system and kernel update on a Server as an administrator, and waits up to 9 minutes. One that takes longer goes on there: server_updates says how it ended. Never restarts the Server. Needs write.',
  server_container:
    'Reads the last lines of a container log on a Server, or starts, stops or restarts the container. Logs need read; the rest needs write.',
};

/** The tools themselves. The runtime's PreToolUse hook logs each call before it gets here. */
export function setupSessionTools(tools: SetupTools, sessionId: string, runSignal?: AbortSignal) {
  const make = <Name extends SetupToolName>(name: Name) =>
    tool(name, DESCRIPTIONS[name], setupToolSchemas[name].shape, (args, extra) =>
      guarded(
        async () => {
          // The same rules as the console's own routes, whoever calls: a name the REST routes refuse is refused here.
          const parsed = parseSetupCall(name, args);
          if ('error' in parsed) throw validationFailed(parsed.error);
          return text(await tools.run(sessionId, parsed.call, runSignal));
        },
        `${name} failed.`,
        extra,
        runSignal,
      ),
    );
  return SETUP_TOOL_NAMES.map(make);
}
