import {
  AGENT_PAGE_PATH,
  CONFIRM_WORDS,
  clampMcpAppHeight,
  injectMcpAppBootstrap,
  isClearCommand,
  isCompactCommand,
  MCP_APP_DEFAULT_HEIGHT,
  MCP_APP_MAX_HEIGHT,
  type McpApp,
  mcpAppAllowAttribute,
  mcpAppStyleVariables,
  mcpCallToolResultSchema,
  parseGoalCommand,
  sideChatCommand,
} from '@ops-console/shared';
import { type FocusEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { RestoreIcon } from '../components/ui/icons';
import {
  mcpAppCallTool,
  mcpAppDocument,
  mcpAppReadResource,
  mcpAppSetModelContext,
  mcpAppToolInfo,
  useMcpApps,
  useMcpAppToolDefinition,
} from '../lib/agent-pages-queries';
import { desktopBridge } from '../lib/desktop';
import { useHealth, useRunQueue } from '../lib/queries';
import { useHtmlRenderTheme } from './html-render-theme';
import { attachMcpAppDocumentLink } from './mcp-app-document-link';
import {
  type McpAppDisplayMode,
  type McpAppHost,
  type McpAppHostContext,
  McpAppHostRefusal,
  makeMcpAppHost,
  mcpResourceBytes,
} from './mcp-app-host';
import { usePageLinkOpener } from './page-links';

/**
 * An MCP App under its tool call (t3code `McpAppFrame`, MIT, see NOTICE): the app's page in a sandboxed frame, its
 * bridge answered with the Session's server, the operator's approvals, the frame's size, theme and display mode.
 */

/** Full screen puts the app's box in the top layer, out of the conversation's moving rows, so it never reloads. */
const fullscreenSupported = typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
/** Input on the console's own page this recently is not the app's: it cannot ask for full screen on it. */
const PAGE_ACTIVATION_MS = 5_000;

// Input inside the frame never reaches this page, so input here marks activation the app did not make.
let lastPageInputAt = Number.NEGATIVE_INFINITY;
if (typeof window !== 'undefined') {
  const note = () => {
    lastPageInputAt = performance.now();
  };
  if (navigator.userActivation?.isActive) note();
  for (const type of ['pointerdown', 'pointerup', 'touchend', 'keydown'] as const) {
    window.addEventListener(type, note, true);
  }
}

/** Approvals an app is waiting on, across every app on the page: none may go full screen over one. */
let openApprovals = 0;

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // A browser may start the download after the click's task.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A request the console refused, with words the app may show. */
const refusal = (error: unknown) =>
  new McpAppHostRefusal(error instanceof Error && error.message.trim() !== '' ? error.message : 'Request failed.');

/** What the console does with a message before the agent reads it, for the approval of one an app wrote. */
function messageEffect(text: string): string | undefined {
  if (
    isClearCommand(text) ||
    isCompactCommand(text) ||
    parseGoalCommand(text) !== null ||
    sideChatCommand(text) !== null
  )
    return `The console reads this as its command ${text.trim().split(/\s/)[0]}.`;
  if (CONFIRM_WORDS.includes(text.trim().toLowerCase()))
    return 'In an Alert Session this confirms the Alert and starts its Fix.';
}

type Ask = { title: string; detail: string; note?: string | undefined; settle: (approved: boolean) => void };

/**
 * The app of the tool call `callId`, once its page is captured. Read only (a device without the Sessions scope): the
 * app shows, and its messages to the Session are refused.
 */
export function McpAppFrame({
  sessionId,
  callId,
  server,
  readOnly = false,
  awaitingUser = false,
  onFullscreenChange,
}: {
  sessionId: string;
  callId: string;
  server: string;
  readOnly?: boolean;
  /** The Session waits on the operator (a question, an approval): the app steps out of full screen to show it. */
  awaitingUser?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const apps = useMcpApps(sessionId);
  const app = apps.data?.find((one) => one.call_id === callId);
  const missing = apps.isSuccess && app === undefined;
  const { refetch } = apps;
  // The part can come before the list that holds its app: the list is read once more.
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!missing || asked) return;
    setAsked(true);
    void refetch();
  }, [missing, asked, refetch]);
  if (app !== undefined)
    return (
      <McpAppView
        sessionId={sessionId}
        app={app}
        readOnly={readOnly}
        awaitingUser={awaitingUser}
        onFullscreenChange={onFullscreenChange}
      />
    );
  if (apps.isPending || apps.isFetching || (missing && !asked)) return null;
  return (
    <p className="m-0 rounded-lg border border-line px-3 py-2 text-xs text-neutral-600">
      Unable to load the {server} app
    </p>
  );
}

function McpAppView({
  sessionId,
  app,
  readOnly,
  awaitingUser,
  onFullscreenChange,
}: {
  sessionId: string;
  app: McpApp;
  readOnly: boolean;
  awaitingUser: boolean;
  onFullscreenChange: ((fullscreen: boolean) => void) | undefined;
}) {
  const theme = useHtmlRenderTheme();
  const version = useHealth().data?.data.version ?? '0.0.0';
  const toolDefinition = useMcpAppToolDefinition(sessionId, app.call_id, app.tool).data ?? undefined;
  const queue = useRunQueue(sessionId);
  const openLink = usePageLinkOpener();
  const boxRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const hostRef = useRef<McpAppHost | null>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(MCP_APP_DEFAULT_HEIGHT);
  const [displayMode, setDisplayMode] = useState<McpAppDisplayMode>('inline');
  const [navigatedAway, setNavigatedAway] = useState(false);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [closed, setClosed] = useState(false);
  const [failed, setFailed] = useState(false);
  // Show app after a close loads a new document, with a new proof.
  const [opening, setOpening] = useState(0);
  // The frame keeps its first address: a new one would reload the app.
  const [appDocument, setAppDocument] = useState<{ html: string; proof: string } | null>(null);
  const [asking, setAsking] = useState<Ask | null>(null);

  // Read live values without rebuilding the host, which would lose the app's state.
  const live = useRef({ theme, width, displayMode, toolDefinition, awaitingUser, readOnly, version, openLink, queue });
  live.current = { theme, width, displayMode, toolDefinition, awaitingUser, readOnly, version, openLink, queue };

  // biome-ignore lint/correctness/useExhaustiveDependencies: a document is made once per opening; the scheme is the one at load
  useEffect(() => {
    let current = true;
    mcpAppDocument(sessionId, app.call_id).then(
      (html) => {
        if (!current) return;
        const proof = crypto.randomUUID();
        // The app paints before `ui/initialize`, so its colour scheme goes in with the document.
        setAppDocument({ html: injectMcpAppBootstrap(html, proof, live.current.theme.appearance), proof });
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [sessionId, app.call_id, opening]);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    setWidth(box.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
      // Full screen reports the window, which can change height alone.
      if (fullscreenSupported && box.matches(':popover-open')) hostRef.current?.updateHostContext();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // An approval or a question for the operator takes the app out of full screen, so it shows.
  const [steppedAsideFor, setSteppedAsideFor] = useState(awaitingUser);
  if (steppedAsideFor !== awaitingUser) {
    setSteppedAsideFor(awaitingUser);
    if (awaitingUser) setDisplayMode('inline');
  }

  const fullscreen = displayMode === 'fullscreen';
  // The box is in the top layer exactly while it is full screen; the conversation keeps its row drawn meanwhile.
  useEffect(() => {
    const box = boxRef.current;
    if (!fullscreen || !box || !fullscreenSupported) return;
    if (!box.matches(':popover-open')) box.showPopover();
    onFullscreenChange?.(true);
    return () => {
      if (box.matches(':popover-open')) box.hidePopover();
      onFullscreenChange?.(false);
    };
  }, [fullscreen, onFullscreenChange]);

  // Escape (light dismiss) closes the popover without React: the app goes back inline.
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !fullscreenSupported) return;
    box.setAttribute('popover', 'auto');
    const onToggle = (event: Event) => {
      if ((event as Event & { newState?: string }).newState === 'closed') setDisplayMode('inline');
    };
    box.addEventListener('toggle', onToggle);
    return () => box.removeEventListener('toggle', onToggle);
  }, []);

  const onBoxBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (displayMode === 'fullscreen' && next instanceof Node && !event.currentTarget.contains(next)) {
      setDisplayMode('inline');
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: one host per document; live values come through `live`
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (appDocument === null || frame === null) return;
    const hostContext = (): McpAppHostContext => {
      const now = live.current;
      return {
        theme: now.theme.appearance,
        styles: { variables: mcpAppStyleVariables(now.theme.variables) },
        displayMode: now.displayMode,
        availableDisplayModes: fullscreenSupported ? ['inline', 'fullscreen'] : ['inline'],
        containerDimensions:
          now.displayMode === 'fullscreen'
            ? { width: frame.clientWidth || window.innerWidth, height: frame.clientHeight || window.innerHeight }
            : { width: now.width, maxHeight: MCP_APP_MAX_HEIGHT },
        platform: desktopBridge() ? 'desktop' : 'web',
        locale: navigator.language,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        userAgent: `ops-console/${now.version}`,
        deviceCapabilities: {
          touch: window.matchMedia('(pointer: coarse)').matches,
          hover: window.matchMedia('(hover: hover)').matches,
        },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        ...(now.toolDefinition === undefined ? {} : { toolInfo: { tool: now.toolDefinition } }),
      };
    };
    // The app goes back inline first, so the approval shows above it.
    const ask = (title: string, detail: string, note?: string) => {
      flushSync(() => setDisplayMode('inline'));
      openApprovals += 1;
      return new Promise<boolean>((resolve) =>
        setAsking({
          title,
          detail,
          note,
          settle: (approved) => {
            openApprovals -= 1;
            setAsking(null);
            resolve(approved);
          },
        }),
      );
    };
    const requireCurrentDocument = () => {
      if (hostRef.current !== host) throw new McpAppHostRefusal('The app document was closed.');
    };
    const link = attachMcpAppDocumentLink(
      frame,
      appDocument.html,
      appDocument.proof,
      (data) => host.receive(data),
      (reason) => {
        hostRef.current = null;
        host.dispose();
        if (reason === 'missing') setBridgeMissing(true);
        else setNavigatedAway(true);
        setDisplayMode('inline');
      },
    );
    const host = makeMcpAppHost({
      app,
      hostVersion: live.current.version,
      post: link.post,
      hostContext,
      callTool: async ({ name, arguments: args }) => {
        const info = await mcpAppToolInfo(sessionId, app.call_id, name).catch((error: unknown) => {
          throw refusal(error);
        });
        requireCurrentDocument();
        if (!info.callable) throw new McpAppHostRefusal('This app cannot call that tool.');
        if (!info.read_only) {
          const approved = await ask(
            `Allow ${app.server} to run ${info.title ?? name}?`,
            JSON.stringify(args, null, 2),
          );
          if (!approved) throw new McpAppHostRefusal('Declined by the user.');
        }
        requireCurrentDocument();
        return mcpAppCallTool(sessionId, app.call_id, name, args).catch((error: unknown) => {
          throw refusal(error);
        });
      },
      readResource: ({ uri }) =>
        mcpAppReadResource(sessionId, app.call_id, uri).catch((error: unknown) => {
          throw refusal(error);
        }),
      openLink: async (url) => {
        if (document.activeElement !== frame || navigator.userActivation?.isActive !== true) {
          throw new McpAppHostRefusal('Links open only from a click in the app.');
        }
        live.current.openLink(url);
      },
      sendMessage: async (text) => {
        if (live.current.readOnly) throw new McpAppHostRefusal('Messages are not available here.');
        const approved = await ask(`Send this message from ${app.server}?`, text, messageEffect(text));
        if (!approved) throw new McpAppHostRefusal('Declined by the user.');
        requireCurrentDocument();
        // Queued as t3code sends it: it starts now with no run going, or after the running turn. The app wrote it.
        await live.current.queue.queue.mutateAsync({ text, typed: '' }).catch((error: unknown) => {
          throw refusal(error);
        });
      },
      updateModelContext: (context) =>
        mcpAppSetModelContext(sessionId, app.call_id, {
          ...(context.content === undefined ? {} : { content: context.content }),
          ...(context.structuredContent === undefined ? {} : { structured_content: context.structuredContent }),
        }).then(
          () => undefined,
          (error: unknown) => {
            throw refusal(error);
          },
        ),
      requestDisplayMode: async (mode) => {
        const otherFullscreen = document.querySelector('[data-mcp-app-fullscreen]');
        if (
          mode === 'fullscreen' &&
          (!fullscreenSupported ||
            document.activeElement !== frame ||
            navigator.userActivation?.isActive !== true ||
            performance.now() - lastPageInputAt < PAGE_ACTIVATION_MS ||
            live.current.awaitingUser ||
            openApprovals > 0 ||
            (otherFullscreen !== null && otherFullscreen !== boxRef.current))
        ) {
          return live.current.displayMode;
        }
        setDisplayMode(mode);
        return mode;
      },
      downloadFile: async (files) => {
        const names = files.map((file) => file.name).join(', ');
        const approved = await ask(`Save ${names} from ${app.server}?`, '');
        if (!approved) throw new McpAppHostRefusal('Declined by the user.');
        for (const file of files) {
          requireCurrentDocument();
          let bytes: Uint8Array | undefined;
          let mimeType = file.mimeType ?? 'application/octet-stream';
          if (file.kind === 'embedded') bytes = file.bytes;
          else {
            const read = await mcpAppReadResource(sessionId, app.call_id, file.uri).catch((error: unknown) => {
              throw refusal(error);
            });
            const content = read.contents[0];
            bytes = mcpResourceBytes(content);
            const declared = (content as { mimeType?: unknown } | undefined)?.mimeType;
            if (typeof declared === 'string') mimeType = declared;
          }
          if (bytes === undefined) throw new McpAppHostRefusal(`${file.name} has no contents.`);
          if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new McpAppHostRefusal(`${file.name} is too large to save.`);
          requireCurrentDocument();
          saveBlob(new Blob([bytes.slice()], { type: mimeType }), file.name);
        }
      },
      onRequestTeardown: () => {
        if (live.current.displayMode === 'fullscreen') {
          setDisplayMode('inline');
          return;
        }
        // A new document may have mounted while this one wound down.
        void host.teardown().then(() => {
          if (hostRef.current === host) setClosed(true);
        });
      },
      onSizeChanged: (size) => {
        // A full-screen height is not the inline one.
        if (live.current.displayMode === 'fullscreen') return;
        if (size.height !== undefined) setHeight(clampMcpAppHeight(size.height));
      },
    });
    hostRef.current = host;
    // The captured call: the app gets its input and result once it has initialized.
    const result = mcpCallToolResultSchema.safeParse(app.tool_result);
    host.setToolCall({ arguments: app.tool_input, result: result.success ? result.data : undefined });
    return () => {
      hostRef.current = null;
      void host.teardown();
      host.dispose();
      link.dispose();
    };
  }, [appDocument]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each change is sent to the app as a context change
  useEffect(() => {
    hostRef.current?.updateHostContext();
  }, [theme, width, displayMode, toolDefinition]);

  const approval = asking && (
    <ConfirmDialog
      title={asking.title}
      action="Allow"
      dismiss="Deny"
      onConfirm={() => asking.settle(true)}
      onCancel={() => asking.settle(false)}
    >
      {asking.detail && (
        <pre className="m-0 max-h-60 overflow-auto rounded-md bg-bg p-2 font-mono text-[11px] whitespace-pre-wrap">
          {asking.detail}
        </pre>
      )}
      {asking.note && <p className="mt-2 mb-0">{asking.note}</p>}
    </ConfirmDialog>
  );

  if (closed) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-xs text-neutral-600">
        <span>The {app.server} app was closed</span>
        <Button
          className="px-2 py-1 text-xs"
          onClick={() => {
            setAppDocument(null);
            setNavigatedAway(false);
            setOpening((count) => count + 1);
            setClosed(false);
          }}
        >
          Show app
        </Button>
      </div>
    );
  }

  if (bridgeMissing) {
    return (
      <p className="m-0 rounded-lg border border-line px-3 py-2 text-xs text-neutral-600">
        The {app.server} app did not start its bridge to the console, so it cannot run.
      </p>
    );
  }

  return (
    // The inline row keeps its height while the app is full screen, so the conversation does not jump.
    <div
      data-mcp-app={app.call_id}
      className={app.prefers_border === true ? 'box-content overflow-hidden rounded-lg border border-line' : undefined}
      style={{ height }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: focus leaving the full-screen box takes it back inline */}
      <div
        ref={boxRef}
        onBlur={onBoxBlur}
        data-mcp-app-fullscreen={fullscreen ? '' : undefined}
        // A popover's own styles (fixed, centred, bordered) give way to these inline.
        className={
          fullscreen
            ? 'fixed inset-0 m-0 flex size-full max-h-none max-w-none flex-col overflow-hidden border-0 bg-bg p-0 text-text'
            : 'static m-0 block size-full overflow-hidden border-0 bg-transparent p-0 text-inherit'
        }
      >
        {fullscreen && (
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-line px-3 text-sm">
            <span className="truncate">{app.server}</span>
            <Button
              icon
              aria-label="Exit full screen"
              title="Exit full screen"
              className="size-7 p-0"
              onClick={() => setDisplayMode('inline')}
            >
              <RestoreIcon />
            </Button>
          </div>
        )}
        {navigatedAway ? (
          <p className="m-0 flex size-full items-center justify-center text-xs text-neutral-600">
            The {app.server} app left its page and was stopped
          </p>
        ) : appDocument !== null ? (
          <iframe
            // The address never changes, so a new document takes a new frame.
            key={appDocument.proof}
            ref={frameRef}
            src={AGENT_PAGE_PATH}
            referrerPolicy="no-referrer"
            title={`${app.server} app`}
            // Without allow-same-origin the app has an opaque origin: no reach into the console's session or API.
            sandbox="allow-scripts allow-forms"
            allow={mcpAppAllowAttribute(app.permissions)}
            className={`block w-full border-0 ${fullscreen ? 'min-h-0 flex-1' : 'h-full'}`}
            style={{ colorScheme: theme.appearance }}
          />
        ) : failed ? (
          <p className="m-0 flex size-full items-center justify-center text-xs text-neutral-600">
            Unable to load the {app.server} app
          </p>
        ) : null}
      </div>
      {approval}
    </div>
  );
}
