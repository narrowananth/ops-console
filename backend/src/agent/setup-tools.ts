import { tool } from '@anthropic-ai/claude-agent-sdk';
import {
  AccessLevel,
  CONNECTION_CATALOG,
  ConnectorId,
  connectionTypeSchema,
  createConnectionSchema,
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
  return `You also set up and look after the operator's database Connections, remote MCP Servers and Connectors with the ops-console tools. The console has no Connections page: you save every Connection yourself.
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
- A database URL (${urlSchemes()}) gives the type, host, port, database and user. An MCP Server URL (https://.../mcp) is added with add_mcp_server, then signed in with authenticate_mcp_server. The operator finishes a sign-in in the browser.`;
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
