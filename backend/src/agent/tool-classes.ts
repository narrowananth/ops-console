import { CONNECTOR_SERVERS, ConnectorId } from '@ops-console/shared';
import { mcpTool } from '../action-log/classify';
import { redact } from '../action-log/redact';

/**
 * The Connector servers whose calls carry page content: a page, a story, a document. The Action Log records each call
 * by its tool and main inputs, capped, never the whole call.
 */
type ClassedServer = {
  service: string;
  /** Other names the same vendor's server arrives under: a plugin, a claude.ai connector, the desktop server. */
  alias: RegExp;
  /** What the agent does when the vendor refuses a call. */
  onRefusal?: string;
  /**
   * The only inputs a tool's Action Log row shows, in place of its main inputs; null keeps the main inputs. An object
   * input shows its keys only.
   */
  shown?: (tool: string) => string[] | null;
  /** The row's pieces read from anywhere in the call, in place of `shown` and the main inputs. */
  pieces?: (input: Record<string, unknown>) => string[];
};

const serverOf = (id: ConnectorId): string => (CONNECTOR_SERVERS[id] as { name: string }).name;

/** The inputs an AWS tool's row shows; any other tool shows its main inputs. */
const AWS_SHOWN: Record<string, string[]> = {
  aws___run_script: ['script', 'aws_profile'],
  aws___get_presigned_url: ['bucket', 'key', 'method'],
  aws___get_tasks: ['task_id'],
  aws___search_documentation: ['search_phrase', 'query'],
  aws___read_documentation: ['url'],
};

/**
 * The inputs an Azure DevOps call's row shows, whatever the tool: the project, the repository, the work item, pull
 * request, pipeline, build, wiki page or test plan, a title, the branches and a query. Never a description, a comment,
 * a page's content or a variable's value.
 */
const AZURE_DEVOPS_SHOWN = [
  'project',
  'repositoryId',
  'repository',
  'workItemId',
  'id',
  'pullRequestId',
  'pipelineId',
  'definitionId',
  'buildId',
  'wikiIdentifier',
  'path',
  'planId',
  'testPlanId',
  'title',
  'sourceRefName',
  'targetRefName',
  'branchName',
  'searchText',
  'query',
];

/** The ids a Microsoft 365 call's row shows: the team, channel or chat, the mailbox and folder, the item or site. */
const MICROSOFT_365_IDS = [
  'teamId',
  'channelId',
  'chatId',
  'chatMessageId',
  'userId',
  'mailFolderId',
  'messageId',
  'calendarId',
  'eventId',
  'driveId',
  'driveItemId',
  'siteId',
  'listId',
  'listItemId',
  'baseSitePageId',
];

/** `value`'s field `name`, in any case: Graph takes `Message` and `message` alike. */
function fieldOf(value: unknown, name: string): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const key = Object.keys(value).find((one) => one.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : (value as Record<string, unknown>)[key];
}

/** The addresses of a list of recipients or attendees. */
const addressesOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const address = fieldOf(fieldOf(item, 'emailAddress'), 'address');
        return typeof address === 'string' ? [address] : [];
      })
    : [];

/**
 * A Microsoft 365 call's row: the ids, a mail's or event's subject, its recipients or attendees, and a search's text.
 * Never a message's body, a chat or channel message's text, an attachment or a file's content.
 */
function microsoft365Pieces(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of MICROSOFT_365_IDS) {
    const value = input[key];
    if (typeof value === 'string' || typeof value === 'number') out.push(piece(key, value));
  }
  const body = input.body;
  const message = fieldOf(body, 'message') ?? body;
  const subject = fieldOf(message, 'subject');
  if (typeof subject === 'string') out.push(piece('subject', subject));
  const to = ['toRecipients', 'ccRecipients', 'bccRecipients', 'attendees'].flatMap((key) =>
    addressesOf(fieldOf(message, key)),
  );
  if (to.length > 0) out.push(`to ${cap(redact(to.join(', ')))}`);
  const requests = fieldOf(body, 'requests');
  const searches = [
    input.$search,
    input.search,
    // `search-files` takes `queryString`, `search-onedrive-files` takes `q`.
    input.queryString,
    input.q,
    ...(Array.isArray(requests) ? requests.map((request) => fieldOf(fieldOf(request, 'query'), 'queryString')) : []),
  ];
  for (const text of searches) if (typeof text === 'string') out.push(piece('search', text));
  return out.slice(0, PIECES);
}

/** The ids a Gmail call's row shows: the thread, message, draft or label it acts on, and the mail it replies to. */
const GMAIL_IDS = ['threadId', 'messageId', 'draftId', 'labelId', 'replyToMessageId', 'replyThreadId'];

/** A list of strings, or one string as a list of one. */
const strings = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];

/**
 * A Gmail call's row: the ids, a sensitive label's option, the label ids added or removed, a search's or filter's
 * query, a new label's name, a mail's or filter's subject, the recipients and a filter's sender. Labels come before the
 * text, so the cap never cuts what a filter does. Never a mail's body, HTML body or forwarded text, or an attachment.
 */
function gmailPieces(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  const criteria = fieldOf(input, 'criteria');
  const action = fieldOf(input, 'action');
  for (const key of GMAIL_IDS) {
    const value = input[key];
    if (typeof value === 'string' || typeof value === 'number') out.push(piece(key, value));
  }
  if (typeof input.labelOption === 'string') out.push(`labelOption ${cap(redact(input.labelOption))}`);
  for (const key of ['labelIds', 'addLabelIds', 'removeLabelIds']) {
    const ids = [...strings(input[key]), ...strings(fieldOf(action, key))];
    if (ids.length > 0) out.push(`${key} ${cap(redact(ids.join(', ')))}`);
  }
  for (const text of [
    input.query,
    fieldOf(criteria, 'query'),
    input.displayName,
    input.subject,
    fieldOf(criteria, 'subject'),
  ])
    if (typeof text === 'string') out.push(piece('text', text));
  const to = [...['to', 'cc', 'bcc'].flatMap((key) => strings(input[key])), ...strings(fieldOf(criteria, 'to'))];
  if (to.length > 0) out.push(`to ${cap(redact(to.join(', ')))}`);
  const from = fieldOf(criteria, 'from');
  if (typeof from === 'string') out.push(`from ${cap(redact(from))}`);
  return out.slice(0, PIECES);
}

const SERVERS: Record<string, ClassedServer> = {
  [serverOf(ConnectorId.Figma)]: {
    service: 'Figma',
    alias: /^(figma-desktop|claude_ai_figma|plugin_figma_figma)$/i,
    onRefusal:
      'If Figma refuses a call (no edit access, a plan or seat without access, a rate limit), call mcp__figma__whoami once and tell the operator the account, plan, tier and seat it reports, and that Starter plans get no calls and View and Collab seats 20 a month. Do not retry the refused call.',
  },
  [serverOf(ConnectorId.Notion)]: { service: 'Notion', alias: /^(claude_ai_notion|plugin_notion_notion)$/i },
  [serverOf(ConnectorId.Shortcut)]: { service: 'Shortcut', alias: /^(claude_ai_shortcut|plugin_shortcut_shortcut)$/i },
  [serverOf(ConnectorId.Render)]: { service: 'Render', alias: /^(claude_ai_render|plugin_render_render)$/i },
  [serverOf(ConnectorId.Terraform)]: {
    service: 'Terraform',
    alias: /^(claude_ai_terraform|plugin_terraform_terraform)$/i,
  },
  // A claude.ai connector may carry more words after the vendor's, as in `claude_ai_Cloudflare_Developer_Platform`.
  [serverOf(ConnectorId.Vercel)]: { service: 'Vercel', alias: /^(claude_ai_vercel(_\w+)?|plugin_vercel_vercel)$/i },
  [serverOf(ConnectorId.Cloudflare)]: {
    service: 'Cloudflare',
    alias: /^(claude_ai_cloudflare(_\w+)?|plugin_cloudflare_cloudflare)$/i,
    // The code says what the call does; it is capped and redacted as any input is.
    shown: (tool) => (tool === 'execute' ? ['code', 'account_id'] : null),
  },
  [serverOf(ConnectorId.Stripe)]: {
    service: 'Stripe',
    alias: /^(claude_ai_stripe(_\w+)?|plugin_stripe_stripe)$/i,
    // Stripe publishes no list of which tools write, and a write's body can hold customer details: every call shows
    // only what it calls.
    shown: () => ['method', 'path'],
  },
  // The plugin's server, also when the operator added it under a name of their own, such as `jenkins-prod`. A build's
  // parameter values and a pipeline or replay script never show: they can hold secrets and run on Jenkins.
  [serverOf(ConnectorId.Jenkins)]: {
    service: 'Jenkins',
    alias: /(?:^|[_-])jenkins(?:[_-]|$)/i,
    shown: () => ['jobFullName', 'jobName', 'parentFullName', 'buildNumber', 'id', 'parameters', 'pattern', 'scmUrl'],
  },
  // AWS's hosted server, also when added by hand as `aws-mcp` or through a plugin. A script shows its first 120
  // characters, capped and redacted as any input is; its other inputs never show, as they can hold secrets.
  [serverOf(ConnectorId.Aws)]: {
    service: 'AWS',
    alias: /^(?:aws[_-]mcp|claude_ai_aws(?:_\w+)?|plugin_[\w-]*_aws(?:[_-]mcp)?)$/i,
    shown: (tool) => AWS_SHOWN[tool] ?? null,
  },
  // Microsoft's server, also when added by hand as `ado`, through a plugin or as a claude.ai connector.
  [serverOf(ConnectorId.AzureDevOps)]: {
    service: 'Azure DevOps',
    alias:
      /^(?:ado(?:[_-]\w+)?|azure[_-]?devops(?:[_-]mcp)?|claude_ai_azure[_-]?devops(?:_\w+)?|plugin_[\w-]*_(?:ado|azure[_-]?devops))$/i,
    shown: () => AZURE_DEVOPS_SHOWN,
  },
  // Softeria's server, also when added by hand as `ms-365`, `microsoft365` and the like, or through a plugin.
  [serverOf(ConnectorId.Microsoft365)]: {
    service: 'Microsoft 365',
    alias:
      /^(?:(?:softeria[_-])?ms[_-]?365(?:[_-][\w-]+)?|microsoft[_-]?365(?:[_-]mcp(?:[_-]server)?)?|plugin_[\w-]*_(?:ms[_-]?365|microsoft[_-]?365)(?:[_-]mcp(?:[_-]server)?)?)$/i,
    pieces: microsoft365Pieces,
  },
  // Google's server, also as a claude.ai connector, through a plugin, or added by hand as `gmail-work` or `google-gmail`.
  [serverOf(ConnectorId.Gmail)]: {
    service: 'Gmail',
    alias:
      /^(?:gmail(?:[_-][\w-]+)?|google[_-]?gmail(?:[_-]mcp)?|claude_ai_gmail(?:_\w+)?|plugin_[\w-]*_gmail(?:[_-]mcp)?)$/i,
    pieces: gmailPieces,
  },
};

/** The server's entry: the console's own, or one arriving under a name of the same vendor, in any case. */
function serverFor(server: string): ClassedServer | null {
  const own = Object.entries(SERVERS).find(([name]) => name === server.toLowerCase());
  return own ? own[1] : (Object.values(SERVERS).find((entry) => entry.alias.test(server)) ?? null);
}

/** What the agent is told about a server, when there is something to tell. */
export function toolNote(server: string): string | null {
  return SERVERS[server]?.onRefusal ?? null;
}

/** Whether `toolName` is a tool of one of these servers, under any of the names that server can carry. */
export function isClassedTool(toolName: string): boolean {
  const call = mcpTool(toolName);
  return call !== null && serverFor(call.server) !== null;
}

/** The servers. */
export const CLASSED_SERVERS = Object.keys(SERVERS);

const CAP = 120;
const PIECES = 5;
/** The inputs that say what a call acts on and what it writes: ids, titles and text. */
const MAIN_INPUT =
  /^(?:.*_ids?|.*[a-z]Ids?|ids?|.*_name|run_type|title|name|text|content|new_str|comment|rich_text|query|sql|command|archived|archive)$/;
const IS_ID = /(?:^|_)ids?$|[a-z]Ids?$/;

const cap = (text: string) => (text.length > CAP ? `${text.slice(0, CAP)}…` : text);

/** The names of a list of `{ key, value }` pairs, such as environment variables; null for any other value. */
function pairNames(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const names: string[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object' || !('value' in item) || !('key' in item)) return null;
    if (typeof item.key !== 'string') return null;
    names.push(item.key);
  }
  return names;
}

/** One input as the row shows it: an id with its name, anything else quoted; capped and redacted. */
const piece = (key: string, value: string | number | boolean): string =>
  IS_ID.test(key) ? `${key} ${cap(redact(String(value)))}` : `"${cap(redact(String(value)))}"`;

function mainInputs(value: unknown, key: string, depth: number, out: string[]): void {
  if (out.length >= PIECES) return;
  const names = pairNames(value);
  if (names) {
    // A list of pairs shows its names only: the values are the secrets.
    out.push(`${key} ${cap(redact(names.join(', ')))}`);
  } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    if (MAIN_INPUT.test(key)) out.push(piece(key, value));
  } else if (Array.isArray(value)) {
    for (const item of value.slice(0, PIECES)) mainInputs(item, key, depth, out);
  } else if (value !== null && typeof value === 'object' && depth < 3) {
    for (const [name, item] of Object.entries(value)) mainInputs(item, name, depth + 1, out);
  }
}

/** The tool and its main inputs for the Action Log: capped and redacted, never the whole call. */
export function callSummary(server: string, tool: string, input: Record<string, unknown>): string {
  const classed = serverFor(server);
  if (classed?.pieces) return [tool, ...classed.pieces(input)].join(', ');
  const shown = classed?.shown?.(tool) ?? null;
  const inputs: string[] = [];
  if (shown) {
    for (const key of shown) {
      const value = input[key];
      if (typeof value === 'string' || typeof value === 'number') inputs.push(piece(key, value));
      else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const names = Object.keys(value);
        if (names.length > 0) inputs.push(`${key} ${cap(redact(names.join(', ')))}`);
      }
    }
  } else mainInputs(input, '', 0, inputs);
  return [tool, ...inputs].join(', ');
}
