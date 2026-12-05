import { z } from 'zod';

/**
 * The one script an HTML page runs in the Viewer. A pinch inside the frame goes to the frame's page and never to the
 * console, so this forwards it as numbers, and the console zooms. `'*'` because an opaque frame cannot name the
 * console's origin; the message holds two numbers.
 */
const FORWARDER = `(function () {
  var send = function (message) { parent.postMessage(message, '*'); };
  addEventListener('wheel', function (event) {
    if (!event.ctrlKey) return;
    event.preventDefault();
    send({ type: 'oc-zoom', kind: 'wheel', deltaY: event.deltaY, deltaMode: event.deltaMode });
  }, { passive: false });
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (kind) {
    addEventListener(kind, function (event) {
      event.preventDefault();
      send({ type: 'oc-zoom', kind: kind, scale: event.scale });
    }, { passive: false });
  });
})();`;

const CSP_BASE =
  "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; media-src data: blob:";

let policy: Promise<string> | undefined;

/** `CSP_BASE` plus a `script-src` that admits the forwarder by its hash, and nothing else: the page's own scripts stay blocked. */
function framePolicy(): Promise<string> {
  policy ??= crypto.subtle.digest('SHA-256', new TextEncoder().encode(FORWARDER)).then((digest) => {
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    return `${CSP_BASE}; script-src 'sha256-${hash}'`;
  });
  return policy;
}

/**
 * The HTML file as the frame loads it, and the CSP the frame is given. Our CSP `<meta>` and the forwarder come before
 * the file's first byte, so no page script is read before the policy holds, in a browser that ignores the frame's `csp`
 * attribute too. The `<!doctype html>` in front keeps the `<meta>` from putting a page that has no doctype in quirks mode
 * twice over; a page's own doctype after it is ignored, so a page with none draws in standards mode.
 * A `<meta http-equiv="refresh">` in the file is made inert: the frame runs script for the forwarder, so a page it
 * moved to on its own would run its script too.
 */
export async function framePage(file: Blob): Promise<{ page: Blob; csp: string }> {
  const csp = await framePolicy();
  const top = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp}"><script>${FORWARDER}</script>`;
  return { page: new Blob([top, withoutRefresh(await file.text())], { type: 'text/html' }), csp };
}

/** `html` with every `http-equiv="refresh"` renamed, so no `<meta>` moves the frame to another page. */
export const withoutRefresh = (html: string): string =>
  html.replace(/http-equiv\s*=\s*(["']?)\s*refresh\b/gi, 'http-equiv=$1x-refresh-off');

const ZoomMessage = z.union([
  z.object({
    type: z.literal('oc-zoom'),
    kind: z.literal('wheel'),
    deltaY: z.number(),
    deltaMode: z.number().int().min(0).max(2),
  }),
  z.object({
    type: z.literal('oc-zoom'),
    kind: z.enum(['gesturestart', 'gesturechange', 'gestureend']),
    scale: z.number().positive(),
  }),
]);
export type FrameZoom = z.infer<typeof ZoomMessage>;

/** What a message from the frame asks for, or null for anything that is not the forwarder's two shapes. */
export const readFrameZoom = (data: unknown): FrameZoom | null => {
  const parsed = ZoomMessage.safeParse(data);
  return parsed.success ? parsed.data : null;
};
