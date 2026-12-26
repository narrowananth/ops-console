import { z } from 'zod';

/**
 * MCP Apps (SEP-1865): a tool that declares a `ui://` resource draws that page under its call, in a sandboxed frame
 * (docs/specs/html-renders-and-mcp-apps.md). Shapes and policies follow T3 Code's `packages/shared/src/mcpApp.ts` (MIT,
 * see NOTICE).
 */

export const MCP_APP_PROTOCOL_VERSION = '2026-01-26';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const MCP_APP_RESOURCE_SCHEME = 'ui://';
export const MCP_APP_MIN_HEIGHT = 80;
export const MCP_APP_DEFAULT_HEIGHT = 320;
export const MCP_APP_MAX_HEIGHT = 2000;
export const MCP_APP_MAX_HTML_BYTES = 5 * 1024 * 1024;
/** What one app may tell the agent with `ui/update-model-context`. */
export const MCP_APP_MODEL_CONTEXT_MAX_BYTES = 16 * 1024;
const MAX_DOMAINS = 32;
const MAX_DOMAIN_LENGTH = 256;
const MAX_RESOURCE_URI_LENGTH = 4096;

const domains = z.array(z.string()).optional();

export const mcpAppCspSchema = z.object({
  connect_domains: domains,
  resource_domains: domains,
  frame_domains: domains,
  base_uri_domains: domains,
});
export type McpAppCsp = z.infer<typeof mcpAppCspSchema>;

export const MCP_APP_PERMISSIONS = ['camera', 'microphone', 'geolocation', 'clipboard_write'] as const;
export type McpAppPermission = (typeof MCP_APP_PERMISSIONS)[number];

/** An app captured under a tool call, as `GET /sessions/:id/mcp-apps` lists it. */
export const mcpAppSchema = z.object({
  /** The tool call the app belongs to. */
  call_id: z.string(),
  server: z.string(),
  tool: z.string(),
  resource_uri: z.string(),
  csp: mcpAppCspSchema.nullable(),
  permissions: z.array(z.enum(MCP_APP_PERMISSIONS)),
  prefers_border: z.boolean().nullable(),
  /** The call's arguments and result, which the app gets as `tool-input` and `tool-result`. */
  tool_input: z.record(z.string(), z.unknown()),
  tool_result: z.unknown().nullable(),
  created_at: z.string(),
});
export type McpApp = z.infer<typeof mcpAppSchema>;

/** Whether the app may call a tool, and whether to ask first: a tool without `readOnlyHint` asks. */
export const mcpAppToolInfoSchema = z.object({
  callable: z.boolean(),
  read_only: z.boolean(),
  title: z.string().nullable(),
  /** The tool's definition, for the app's host context. */
  tool: z.unknown().nullable(),
});
export type McpAppToolInfo = z.infer<typeof mcpAppToolInfoSchema>;

export const mcpAppToolInfoBodySchema = z.object({ name: z.string().trim().min(1).max(256) });
export const mcpAppCallToolBodySchema = z.object({
  name: z.string().trim().min(1).max(256),
  arguments: z.record(z.string(), z.unknown()).default({}),
});
export const mcpAppReadResourceBodySchema = z.object({ uri: z.string().min(1).max(MAX_RESOURCE_URI_LENGTH) });
export const mcpAppModelContextBodySchema = z.object({
  content: z.array(z.unknown()).optional(),
  structured_content: z.record(z.string(), z.unknown()).optional(),
});

/** An MCP tool result as an app gets it: content blocks, structured content, an error flag and `_meta`. */
export const mcpCallToolResultSchema = z.object({
  content: z.array(z.unknown()).default([]),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
  _meta: z.unknown().optional(),
});
export type McpCallToolResult = z.infer<typeof mcpCallToolResultSchema>;

// Scheme-qualified origins with an optional subdomain wildcard, so a server cannot widen the policy to everything.
const DOMAIN_PATTERN = /^(?:https?|wss?):\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/i;

function readDomains(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept = value
    .filter(
      (domain): domain is string =>
        typeof domain === 'string' && domain.length <= MAX_DOMAIN_LENGTH && DOMAIN_PATTERN.test(domain),
    )
    .slice(0, MAX_DOMAINS);
  return kept.length === 0 ? undefined : kept;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The resource's `_meta.ui.csp`, keeping only well-formed origins; null when it names none. */
export function readMcpAppCsp(value: unknown): McpAppCsp | null {
  if (!isObject(value)) return null;
  const csp: McpAppCsp = {};
  const pairs = [
    ['connectDomains', 'connect_domains'],
    ['resourceDomains', 'resource_domains'],
    ['frameDomains', 'frame_domains'],
    ['baseUriDomains', 'base_uri_domains'],
  ] as const;
  for (const [from, to] of pairs) {
    const kept = readDomains(value[from]);
    if (kept !== undefined) csp[to] = kept;
  }
  return Object.keys(csp).length === 0 ? null : csp;
}

/** The resource's `_meta.ui.permissions`: the device features the app's frame may ask for. */
export function readMcpAppPermissions(value: unknown): McpAppPermission[] {
  if (!isObject(value)) return [];
  const names: Record<string, McpAppPermission> = {
    camera: 'camera',
    microphone: 'microphone',
    geolocation: 'geolocation',
    clipboardWrite: 'clipboard_write',
  };
  return Object.entries(names).flatMap(([key, permission]) => (isObject(value[key]) ? [permission] : []));
}

/** A tool's `_meta.ui.resourceUri`, or the older flat `ui/resourceUri`; undefined when it declares no `ui://` page. */
export function mcpAppToolResourceUri(meta: unknown): string | undefined {
  if (!isObject(meta)) return undefined;
  const uri = (isObject(meta.ui) ? meta.ui.resourceUri : undefined) ?? meta['ui/resourceUri'];
  return typeof uri === 'string' && uri.length <= MAX_RESOURCE_URI_LENGTH && uri.startsWith(MCP_APP_RESOURCE_SCHEME)
    ? uri
    : undefined;
}

/** Whether a tool's `_meta.ui.visibility` lets an app call it; a tool that names no visibility lets it. */
export function mcpAppToolCallableByApp(meta: unknown): boolean {
  const visibility = isObject(meta) && isObject(meta.ui) ? meta.ui.visibility : undefined;
  return !Array.isArray(visibility) || visibility.includes('app');
}

/** Claude Code names a server's tools `mcp__<server>__<tool>`, other characters turned to `_`. */
const toolNamePart = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, '_');

/** The `mcp__<server>__` prefix Claude Code gives a server's tools. */
export function claudeMcpToolPrefix(server: string): string {
  const part = toolNamePart(server);
  return `mcp__${server.startsWith('claude.ai ') ? part.replace(/_+/g, '_').replace(/^_|_$/g, '') : part}__`;
}

export function claudeMcpToolName(server: string, tool: string): string {
  return `${claudeMcpToolPrefix(server)}${toolNamePart(tool)}`;
}

/** The name an app's page saves under: its tool's. */
export function mcpAppFileName(app: Pick<McpApp, 'tool'>): string {
  return `${app.tool.replace(/[^\w.-]+/g, '-').slice(0, 80) || 'app'}.html`;
}

/**
 * An app's note to the agent as it goes before a prompt: quoted outside input, tagged by the app's call. A tag of this
 * kind inside the note is escaped, so the note cannot end its own quotation.
 */
export function mcpAppNote(callId: string, text: string, updatedAt: string | null): string {
  const key = `mcp_app_${callId.replace(/[^\w.-]/g, '_')}`;
  const quoted = text.replace(/<(?=[\s/]*external_)/gi, '&lt;');
  return `<external_${key}${updatedAt ? ` updated_at="${updatedAt}"` : ''}>${quoted}</external_${key}>`;
}

/** `prompt` after the app notes. A note's tag it starts with itself is escaped, so it is not taken off as one. */
export function withMcpAppNotes(notes: string | null, prompt: string): string {
  const own = prompt.replace(/^(\s*)<(?=external_mcp_app_)/, '$1&lt;');
  return notes === null ? own : `${notes}\n\n${own}`;
}

const LEADING_NOTES = /^(?:\s*<external_(mcp_app_[\w.-]+)(?: updated_at="[^"]*")?>[\s\S]*?<\/external_\1>)+\s*/;

/** A prompt without the app notes the console put before it, as the operator wrote it. */
export function withoutMcpAppNotes(text: string): string {
  return text.replace(LEADING_NOTES, '');
}

/** The app's policy: nothing but what its resource declares. `'self'` is never in it: that is the console's API. */
export function mcpAppContentSecurityPolicy(csp: McpAppCsp | null): string {
  const resources = csp?.resource_domains?.join(' ') ?? '';
  const list = (kept: string[] | undefined, fallback: string) =>
    kept === undefined || kept.length === 0 ? fallback : kept.join(' ');
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources}`.trim(),
    `style-src 'unsafe-inline' ${resources}`.trim(),
    `img-src data: blob: ${resources}`.trim(),
    `font-src data: ${resources}`.trim(),
    `media-src data: blob: ${resources}`.trim(),
    `connect-src ${list(csp?.connect_domains, "'none'")}`,
    `frame-src blob: ${csp?.frame_domains?.join(' ') ?? ''}`.trim(),
    "object-src 'none'",
    `base-uri ${list(csp?.base_uri_domains, "'none'")}`,
    "form-action 'none'",
  ].join('; ');
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The app's document with its policy first, after the doctype so it keeps standards mode. */
export function injectMcpAppCsp(html: string, csp: McpAppCsp | null): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(mcpAppContentSecurityPolicy(csp))}">`;
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html);
  return doctype ? `${doctype[0]}${meta}${html.slice(doctype[0].length)}` : `<!doctype html>${meta}${html}`;
}

export const MCP_APP_DOCUMENT_MESSAGE = 'oc-mcp-app-document';
export const MCP_APP_DOCUMENT_TIMEOUT_MS = 5_000;

/**
 * The scripts every app document starts with, after its policy: the colour scheme before first paint, an empty cookie
 * for analytics code that reads one, and a private port that binds the console's bridge to this document. The console
 * answers only over that port, and acts on a message only once the document confirms it is still the one it loaded, so
 * a page the app navigates to gets nothing.
 */
export function injectMcpAppBootstrap(html: string, proof: string, scheme: 'light' | 'dark'): string {
  const script = `<script>(function(){
var meta=document.createElement("meta");meta.name="color-scheme";meta.content=${JSON.stringify(scheme)};(document.head||document.documentElement).append(meta);
window.addEventListener("message",function(e){if(e.source!==window.parent)return;var m=e.data;if(!m||m.jsonrpc!=="2.0")return;var t=m.method==="ui/notifications/host-context-changed"?m.params&&m.params.theme:m.id!==undefined&&m.method===undefined?m.result&&m.result.hostContext&&m.result.hostContext.theme:undefined;if(t==="light"||t==="dark")document.documentElement.style.colorScheme=t;});
try{void document.cookie;}catch(error){if(error&&error.name==="SecurityError"){Object.defineProperty(document,"cookie",{configurable:true,get:function(){return "";},set:function(){}});}}
var host=window.parent,channel=new MessageChannel(),port=channel.port1,live=true;
var post=port.postMessage.bind(port),close=port.close.bind(port);
var check=new Event("oc-mcp-app-document-check"),confirmed=false;var checkDocument=document.dispatchEvent.bind(document);
document.addEventListener(check.type,function(event){if(event===check)confirmed=true;},true);
document.currentScript.remove();
function stop(){if(!live)return;live=false;post({closed:true});close();}
window.addEventListener("pagehide",function(event){if(event.isTrusted)stop();},true);
port.onmessage=function(event){var data=event.data;if(!live||!data)return;confirmed=false;checkDocument(check);if(!confirmed){stop();return;}if("alive" in data)post({alive:data.alive});else{var relayed=new MessageEvent("message",{data:data.message,origin:data.origin});Object.defineProperty(relayed,"source",{value:host});window.dispatchEvent(relayed);}};
host.postMessage({oc:${JSON.stringify(MCP_APP_DOCUMENT_MESSAGE)},proof:${JSON.stringify(proof).replace(/</g, '\\u003c')}},"*",[channel.port2]);
})();</script>`;
  const prefix =
    /^(?:\uFEFF?\s*<!doctype\s+html\s*>\s*)?(?:<meta http-equiv="Content-Security-Policy" content="[^"]*">)?/i.exec(
      html,
    )?.[0] ?? '';
  return `${prefix || '<!doctype html>'}${script}${html.slice(prefix.length)}`;
}

export function mcpAppAllowAttribute(permissions: readonly McpAppPermission[]): string {
  return permissions.map((one) => (one === 'clipboard_write' ? 'clipboard-write' : one)).join('; ');
}

export function clampMcpAppHeight(height: number): number {
  if (!Number.isFinite(height)) return MCP_APP_DEFAULT_HEIGHT;
  return Math.round(Math.min(MCP_APP_MAX_HEIGHT, Math.max(MCP_APP_MIN_HEIGHT, height)));
}

/** The theme variables an app reads (`--color-*` and friends), from the console's HTML render theme. */
export function mcpAppStyleVariables(theme: Readonly<Record<string, string>>): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ['--color-background-primary', theme['--background']],
    ['--color-background-secondary', theme['--card']],
    ['--color-background-tertiary', theme['--muted']],
    ['--color-background-inverse', theme['--foreground']],
    ['--color-background-info', theme['--info']],
    ['--color-background-danger', theme['--destructive-surface']],
    ['--color-background-warning', theme['--warning-surface']],
    ['--color-text-primary', theme['--foreground']],
    ['--color-text-secondary', theme['--muted-foreground']],
    ['--color-text-tertiary', theme['--muted-foreground']],
    ['--color-text-inverse', theme['--background']],
    ['--color-text-info', theme['--info-foreground']],
    ['--color-text-danger', theme['--destructive-foreground']],
    ['--color-text-success', theme['--success-foreground']],
    ['--color-text-warning', theme['--warning-foreground']],
    ['--color-border-primary', theme['--border']],
    ['--color-border-secondary', theme['--input']],
    ['--color-border-danger', theme['--destructive']],
    ['--color-ring-primary', theme['--ring']],
    ['--font-sans', theme['--font-sans']],
    ['--font-mono', theme['--font-mono']],
    ['--border-radius-md', theme['--radius']],
  ];
  return Object.fromEntries(pairs.filter((pair): pair is [string, string] => pair[1] !== undefined && pair[1] !== ''));
}
