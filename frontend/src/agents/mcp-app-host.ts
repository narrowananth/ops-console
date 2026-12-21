import { MCP_APP_PROTOCOL_VERSION, type McpApp, type McpCallToolResult } from '@ops-console/shared';

/**
 * The console's side of an MCP App's bridge (SEP-1865): JSON-RPC 2.0 the app posts, answered with the Session's
 * server, the operator's approvals and the frame's size and theme. Ported from T3 Code's
 * `packages/client-runtime/src/mcpApps/host.ts` (MIT, see NOTICE).
 */

const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_PENDING_REQUESTS = 16;
const TEARDOWN_TIMEOUT_MS = 2000;
const MAX_DOWNLOAD_NAME = 200;
const encoder = new TextEncoder();

type JsonRpcId = string | number;

export type McpAppDisplayMode = 'inline' | 'fullscreen' | 'pip';

export type McpAppHostContext = {
  theme: 'light' | 'dark';
  styles: { variables: Readonly<Record<string, string>> };
  displayMode: McpAppDisplayMode;
  availableDisplayModes: readonly McpAppDisplayMode[];
  /** `maxHeight` when the frame follows the app's height, `height` when the app must fit a fixed box. */
  containerDimensions: { width: number; maxHeight: number } | { width: number; height: number };
  platform: 'web' | 'desktop' | 'mobile';
  locale?: string;
  timeZone?: string;
  userAgent?: string;
  deviceCapabilities?: { touch?: boolean; hover?: boolean };
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
  toolInfo?: { tool: unknown };
};

export type McpAppDownload =
  | { kind: 'embedded'; name: string; mimeType: string; bytes: Uint8Array }
  | { kind: 'link'; name: string; uri: string; mimeType?: string };

/** A refusal whose words reach the app as they are. */
export class McpAppHostRefusal extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function base64Bytes(value: string): Uint8Array | undefined {
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/** A resource's bytes: its text, or its base64 `blob`. */
export function mcpResourceBytes(content: unknown): Uint8Array | undefined {
  if (!isObject(content)) return undefined;
  if (typeof content.text === 'string') return encoder.encode(content.text);
  if (typeof content.blob === 'string') return base64Bytes(content.blob);
  return undefined;
}

export type McpAppHostOptions = {
  app: Pick<McpApp, 'csp' | 'permissions'>;
  hostVersion: string;
  post: (message: unknown) => void;
  hostContext: () => McpAppHostContext;
  callTool: (input: { name: string; arguments: Record<string, unknown> }) => Promise<McpCallToolResult>;
  readResource: (input: { uri: string }) => Promise<unknown>;
  openLink: (url: string) => Promise<void>;
  sendMessage: (text: string) => Promise<void>;
  /** Replaces what this app tells the agent with the next message; no content clears it. */
  updateModelContext: (context: { content?: unknown[]; structuredContent?: Record<string, unknown> }) => Promise<void>;
  requestDisplayMode: (mode: McpAppDisplayMode) => Promise<McpAppDisplayMode>;
  downloadFile: (files: readonly McpAppDownload[]) => Promise<void>;
  onRequestTeardown: () => void;
  onSizeChanged: (size: { width?: number; height?: number }) => void;
};

export type McpAppHost = {
  /** Handles one message the app posted; the caller checked where it came from. */
  receive: (data: unknown) => void;
  setToolCall: (call: { arguments: unknown; result: McpCallToolResult | undefined }) => void;
  updateHostContext: () => void;
  /** Asks the app to wrap up (`ui/resource-teardown`), then stops; resolves when it answers or after two seconds. */
  teardown: () => Promise<void>;
  dispose: () => void;
};

const stringify = (value: unknown): string | undefined => {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
};

const isId = (value: unknown): value is JsonRpcId =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

const BLOCK_FIELDS = new Map<string, readonly string[]>([
  ['text', ['text']],
  ['image', ['data', 'mimeType']],
  ['audio', ['data', 'mimeType']],
  ['resource_link', ['uri', 'name']],
]);

function isContentBlock(block: unknown): boolean {
  if (!isObject(block) || typeof block.type !== 'string') return false;
  if (block.type === 'resource') {
    const resource = block.resource;
    return (
      isObject(resource) &&
      typeof resource.uri === 'string' &&
      (typeof resource.text === 'string' || typeof resource.blob === 'string')
    );
  }
  const fields = BLOCK_FIELDS.get(block.type);
  return fields !== undefined && fields.every((field) => typeof block[field] === 'string');
}

/**
 * The MCP Apps SDK rejects a whole notification over one field it does not take: a null where a field is absent
 * (Codex sends `_meta: null`), or a content block MCP does not define.
 */
export function normalizeToolResult(result: McpCallToolResult): McpCallToolResult {
  return {
    content: Array.isArray(result.content) ? result.content.filter(isContentBlock) : [],
    ...(isObject(result.structuredContent) ? { structuredContent: result.structuredContent } : {}),
    ...(result.isError === true ? { isError: true } : {}),
    ...(isObject(result._meta) ? { _meta: result._meta } : {}),
  };
}

const errorMessage = (error: unknown) =>
  error instanceof McpAppHostRefusal
    ? error.message
    : error instanceof Error && error.message.trim() !== ''
      ? error.message
      : 'Request failed.';

export function makeMcpAppHost(options: McpAppHostOptions): McpAppHost {
  let initialized = false;
  let disposed = false;
  let toolCall: { arguments: unknown; result: McpCallToolResult | undefined } | undefined;
  let toolCallSent = false;
  let pending = 0;
  let sentContext: McpAppHostContext | undefined;
  let appDisplayModes: readonly string[] | undefined;
  let nextHostRequestId = 0;
  const hostRequests = new Map<string, () => void>();

  const post = (message: unknown) => {
    if (!disposed) options.post(message);
  };
  const notify = (method: string, params: unknown) => post({ jsonrpc: '2.0', method, params });
  const respond = (id: JsonRpcId, result: unknown) => post({ jsonrpc: '2.0', id, result });
  const fail = (id: JsonRpcId, code: number, message: string) => post({ jsonrpc: '2.0', id, error: { code, message } });

  const sendToolCall = () => {
    if (!initialized || toolCall === undefined || toolCallSent) return;
    toolCallSent = true;
    notify('ui/notifications/tool-input', { arguments: isObject(toolCall.arguments) ? toolCall.arguments : {} });
    if (toolCall.result !== undefined) notify('ui/notifications/tool-result', normalizeToolResult(toolCall.result));
  };

  const answer = (id: JsonRpcId, run: () => Promise<unknown>) => {
    if (pending >= MAX_PENDING_REQUESTS) {
      fail(id, -32000, 'Too many requests in flight.');
      return;
    }
    pending += 1;
    void run().then(
      (result) => {
        pending -= 1;
        respond(id, result);
      },
      (error: unknown) => {
        pending -= 1;
        fail(id, -32000, errorMessage(error));
      },
    );
  };

  const handleRequest = (id: JsonRpcId, method: string, params: Record<string, unknown>) => {
    switch (method) {
      case 'ui/initialize': {
        const declared = isObject(params.appCapabilities) ? params.appCapabilities.availableDisplayModes : undefined;
        appDisplayModes = Array.isArray(declared)
          ? declared.filter((mode): mode is string => typeof mode === 'string')
          : undefined;
        sentContext = options.hostContext();
        respond(id, {
          protocolVersion: MCP_APP_PROTOCOL_VERSION,
          hostInfo: { name: 'ops-console', version: options.hostVersion },
          hostCapabilities: {
            openLinks: {},
            serverTools: {},
            serverResources: {},
            logging: {},
            message: { text: {} },
            updateModelContext: { text: {}, structuredContent: {} },
            downloadFile: {},
            sandbox: {
              ...(options.app.csp === null ? {} : { csp: cspForApp(options.app.csp) }),
              ...(options.app.permissions.length === 0
                ? {}
                : { permissions: permissionsForApp(options.app.permissions) }),
            },
          },
          hostContext: sentContext,
        });
        return;
      }
      case 'ping':
        respond(id, {});
        return;
      case 'tools/call': {
        const name = params.name;
        const args = params.arguments ?? {};
        if (typeof name !== 'string' || name.trim() === '' || !isObject(args)) {
          fail(id, -32602, 'tools/call needs a tool name and object arguments.');
          return;
        }
        answer(id, () => options.callTool({ name, arguments: args }).then(normalizeToolResult));
        return;
      }
      case 'resources/read': {
        const uri = params.uri;
        if (typeof uri !== 'string' || uri.trim() === '') {
          fail(id, -32602, 'resources/read needs a uri.');
          return;
        }
        answer(id, () => options.readResource({ uri }));
        return;
      }
      case 'ui/open-link': {
        const url = params.url;
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
          fail(id, -32602, 'Only http(s) links can be opened.');
          return;
        }
        answer(id, () => options.openLink(url).then(() => ({})));
        return;
      }
      case 'ui/message': {
        // The SDK sends an array of content blocks; the spec text shows one block.
        const blocks = Array.isArray(params.content) ? params.content : [params.content];
        const texts = blocks.map((block) =>
          isObject(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : undefined,
        );
        if (params.role !== 'user' || texts.length === 0 || texts.includes(undefined)) {
          fail(id, -32602, 'Only text messages from the user role are supported.');
          return;
        }
        const text = texts.join('\n').trim();
        if (text === '') {
          fail(id, -32602, 'ui/message needs non-empty text.');
          return;
        }
        answer(id, () => options.sendMessage(text).then(() => ({})));
        return;
      }
      case 'ui/request-display-mode': {
        const current = options.hostContext().displayMode;
        const mode = params.mode;
        // A mode the console lacks, or the app did not declare, keeps the current one.
        const allowed =
          typeof mode === 'string' &&
          options.hostContext().availableDisplayModes.includes(mode as McpAppDisplayMode) &&
          (appDisplayModes === undefined || appDisplayModes.includes(mode));
        if (!allowed || mode === current) {
          respond(id, { mode: current });
          return;
        }
        answer(id, () => options.requestDisplayMode(mode as McpAppDisplayMode).then((result) => ({ mode: result })));
        return;
      }
      case 'ui/update-model-context': {
        const content = params.content;
        const structured = params.structuredContent;
        if ((content !== undefined && !Array.isArray(content)) || (structured !== undefined && !isObject(structured))) {
          fail(id, -32602, 'Model context needs content blocks or an object of structured content.');
          return;
        }
        answer(id, () =>
          options
            .updateModelContext({
              ...(content === undefined ? {} : { content }),
              ...(structured === undefined ? {} : { structuredContent: structured }),
            })
            .then(() => ({})),
        );
        return;
      }
      case 'ui/download-file': {
        const files = readDownloads(params.contents);
        if (files === undefined) {
          fail(id, -32602, 'ui/download-file needs embedded resources or resource links.');
          return;
        }
        answer(id, () =>
          options.downloadFile(files).then(
            () => ({}),
            (error: unknown) => (error instanceof McpAppHostRefusal ? { isError: true } : Promise.reject(error)),
          ),
        );
        return;
      }
      default:
        fail(id, -32601, `Method not found: ${method}`);
    }
  };

  const handleNotification = (method: string, params: Record<string, unknown>) => {
    switch (method) {
      case 'ui/notifications/initialized':
        if (initialized) return;
        initialized = true;
        sendToolCall();
        host.updateHostContext();
        return;
      case 'ui/notifications/size-changed': {
        const width = typeof params.width === 'number' ? params.width : undefined;
        const height = typeof params.height === 'number' ? params.height : undefined;
        if (width !== undefined || height !== undefined) {
          options.onSizeChanged({
            ...(width === undefined ? {} : { width }),
            ...(height === undefined ? {} : { height }),
          });
        }
        return;
      }
      case 'ui/notifications/request-teardown':
        options.onRequestTeardown();
        return;
      default:
    }
  };

  const handleResponse = (id: JsonRpcId) => {
    const settle = hostRequests.get(String(id));
    if (settle === undefined) return;
    hostRequests.delete(String(id));
    settle();
  };

  const host: McpAppHost = {
    receive: (data) => {
      if (disposed || !isObject(data) || data.jsonrpc !== '2.0') return;
      const requestId = isId(data.id) && typeof data.method === 'string' ? data.id : undefined;
      const json = stringify(data);
      if (json === undefined) {
        if (requestId !== undefined) fail(requestId, -32602, 'Params must be JSON.');
        return;
      }
      if (encoder.encode(json).byteLength > MAX_MESSAGE_BYTES) {
        if (requestId !== undefined) fail(requestId, -32600, 'Message too large.');
        return;
      }
      const method = data.method;
      if (typeof method !== 'string') {
        if (isId(data.id) && ('result' in data || 'error' in data)) handleResponse(data.id);
        return;
      }
      // postMessage keeps undefined, which JSON drops: pass on the JSON form.
      const { params: jsonParams } = JSON.parse(json) as { params?: unknown };
      const params = isObject(jsonParams) ? jsonParams : {};
      if (isId(data.id)) handleRequest(data.id, method, params);
      else handleNotification(method, params);
    },
    setToolCall: (call) => {
      // A running call has no result yet; only its end may replace it.
      if (toolCall === undefined || !toolCallSent) {
        if (toolCall?.result === undefined) toolCall = call;
        sendToolCall();
        return;
      }
      if (toolCall.result !== undefined || call.result === undefined) return;
      toolCall = { arguments: toolCall.arguments, result: call.result };
      notify('ui/notifications/tool-result', normalizeToolResult(call.result));
    },
    updateHostContext: () => {
      // No messages before the app has initialized; it reads the context from the initialize answer.
      if (!initialized || sentContext === undefined) return;
      const next = options.hostContext();
      const changes: Record<string, unknown> = {};
      for (const key of Object.keys(next) as (keyof McpAppHostContext)[]) {
        if (JSON.stringify(next[key]) !== JSON.stringify(sentContext[key])) changes[key] = next[key];
      }
      sentContext = next;
      if (Object.keys(changes).length > 0) notify('ui/notifications/host-context-changed', changes);
    },
    teardown: () =>
      new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
          clearTimeout(timer);
          disposed = true;
          resolve();
        };
        // Before it initialized the app has nothing to save and may not listen.
        if (disposed || !initialized) {
          finish();
          return;
        }
        const id = `oc-host-${nextHostRequestId++}`;
        hostRequests.set(id, finish);
        timer = setTimeout(() => {
          hostRequests.delete(id);
          finish();
        }, TEARDOWN_TIMEOUT_MS);
        post({ jsonrpc: '2.0', id, method: 'ui/resource-teardown', params: {} });
      }),
    dispose: () => {
      disposed = true;
      for (const finish of hostRequests.values()) finish();
      hostRequests.clear();
    },
  };
  return host;
}

/** The policy the app's resource declared, in the spec's names. */
function cspForApp(csp: NonNullable<McpApp['csp']>) {
  return {
    ...(csp.connect_domains ? { connectDomains: csp.connect_domains } : {}),
    ...(csp.resource_domains ? { resourceDomains: csp.resource_domains } : {}),
    ...(csp.frame_domains ? { frameDomains: csp.frame_domains } : {}),
    ...(csp.base_uri_domains ? { baseUriDomains: csp.base_uri_domains } : {}),
  };
}

function permissionsForApp(permissions: McpApp['permissions']) {
  return Object.fromEntries(permissions.map((one) => [one === 'clipboard_write' ? 'clipboardWrite' : one, {}]));
}

function downloadName(uri: unknown, name: unknown): string {
  const raw =
    typeof name === 'string' && name.trim() !== ''
      ? name
      : typeof uri === 'string'
        ? (uri.split(/[?#]/, 1)[0]?.split('/').findLast(Boolean) ?? 'download')
        : 'download';
  let safe = '';
  for (const char of raw) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a file name is replaced
    const next = /[\\/:*?"<>|\u0000-\u001f]/.test(char) ? '-' : char;
    if (safe.length + next.length > MAX_DOWNLOAD_NAME) break;
    safe += next;
  }
  return safe || 'download';
}

function readDownloads(contents: unknown): readonly McpAppDownload[] | undefined {
  if (!Array.isArray(contents) || contents.length === 0) return undefined;
  const files: McpAppDownload[] = [];
  for (const entry of contents) {
    if (!isObject(entry)) return undefined;
    if (entry.type === 'resource' && isObject(entry.resource)) {
      const resource = entry.resource;
      const bytes = mcpResourceBytes(resource);
      if (bytes === undefined) return undefined;
      files.push({
        kind: 'embedded',
        name: downloadName(resource.uri, resource.name),
        mimeType: typeof resource.mimeType === 'string' ? resource.mimeType : 'application/octet-stream',
        bytes,
      });
    } else if (entry.type === 'resource_link' && typeof entry.uri === 'string') {
      files.push({
        kind: 'link',
        name: downloadName(entry.uri, entry.name),
        uri: entry.uri,
        ...(typeof entry.mimeType === 'string' ? { mimeType: entry.mimeType } : {}),
      });
    } else return undefined;
  }
  return files;
}
