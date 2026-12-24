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
 * A `<meta http-equiv="refresh">` in the file is taken out: the frame runs script for the forwarder, so a page it moved
 * to on its own would run its script too. The page is typed as UTF-8, so the frame reads the characters checked here.
 */
export async function framePage(file: Blob): Promise<{ page: Blob; csp: string }> {
  const csp = await framePolicy();
  const top = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp}"><script>${FORWARDER}</script>`;
  return { page: new Blob([withoutRefresh(top, await file.text())], { type: 'text/html;charset=utf-8' }), csp };
}

/**
 * `top` and then `html`, with no `<meta>` that moves the frame to another page. The browser's own parser finds them, so
 * no way of writing one is missed. A page that holds one is written back as parsed and read again, because the frame can
 * parse that text into another tree.
 */
function withoutRefresh(top: string, html: string): string {
  // DOMParser reads `<noscript>` as markup and the frame as text. Both read `<noframes>` as text.
  const text = top + html.replace(/<(\/?)noscript(?=[\s/>])/gi, '<$1noframes');
  const page = new DOMParser().parseFromString(text, 'text/html');
  const found = page.querySelectorAll('meta[http-equiv="refresh" i]');
  if (found.length === 0) return text;
  for (const meta of found) meta.remove();
  // The CSP `<meta>` and the forwarder that `top` puts in front again.
  for (const own of [...page.head.children].slice(0, 2)) own.remove();
  return withoutRefresh(top, page.documentElement.outerHTML);
}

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
