import { AGENT_PAGE_READY, MCP_APP_DOCUMENT_MESSAGE, MCP_APP_DOCUMENT_TIMEOUT_MS } from '@ops-console/shared';

const MAX_UNCONFIRMED_MESSAGES = 256;

/**
 * Loads the app's `html` into a frame on `AGENT_PAGE_PATH` and binds the console's bridge to it. The document's
 * bootstrap hands over a private port with the proof the console put in it; the console answers only over that port,
 * and acts on a message from the frame only once the document confirms over the port it is still the one loaded. A page
 * the app moves to gets nothing: it stops the bridge (`navigated`), as does a document that never hands a port over
 * (`missing`). Ported from T3 Code (MIT).
 */
export function attachMcpAppDocumentLink(
  frame: HTMLIFrameElement,
  html: string,
  proof: string,
  deliver: (data: unknown) => void,
  onStop: (reason: 'missing' | 'navigated') => void,
) {
  const view = frame.ownerDocument.defaultView ?? window;
  let port: MessagePort | undefined;
  let disposed = false;
  let loads = 0;
  let handshake: ReturnType<typeof setTimeout> | undefined;
  let nextProbe = 0;
  const unconfirmed = new Map<number, unknown>();

  const dispose = () => {
    disposed = true;
    clearTimeout(handshake);
    view.removeEventListener('message', receive);
    frame.removeEventListener('load', onLoad);
    if (port !== undefined) {
      port.onmessage = null;
      port.close();
      port = undefined;
    }
    unconfirmed.clear();
  };
  const stop = (reason: 'missing' | 'navigated') => {
    dispose();
    onStop(reason);
  };
  const receive = (event: MessageEvent) => {
    if (disposed || event.source === null || event.source !== frame.contentWindow) return;
    if (port === undefined) {
      if (event.data === AGENT_PAGE_READY) {
        frame.contentWindow?.postMessage(html, '*');
        return;
      }
      const candidate = event.ports[0];
      if (
        event.data?.oc !== MCP_APP_DOCUMENT_MESSAGE ||
        event.data?.proof !== proof ||
        event.ports.length !== 1 ||
        candidate === undefined
      ) {
        for (const transferred of event.ports) transferred.close();
        stop('missing');
        return;
      }
      clearTimeout(handshake);
      port = candidate;
      port.onmessage = (reply: MessageEvent) => {
        if (disposed) return;
        if (reply.data?.closed === true) {
          stop('navigated');
          return;
        }
        const probe: unknown = reply.data?.alive;
        if (typeof probe !== 'number' || !unconfirmed.has(probe)) return;
        const data = unconfirmed.get(probe);
        unconfirmed.delete(probe);
        deliver(data);
      };
      return;
    }
    if (unconfirmed.size >= MAX_UNCONFIRMED_MESSAGES) return;
    unconfirmed.set(nextProbe, event.data);
    port.postMessage({ alive: nextProbe++ });
  };
  const onLoad = () => {
    loads += 1;
    // The page that takes the HTML loads first, then the app's document.
    if (loads > 2) stop(port === undefined ? 'missing' : 'navigated');
    // The bootstrap's message and the frame's load come in either order.
    else if (port === undefined) {
      clearTimeout(handshake);
      handshake = setTimeout(() => stop('missing'), MCP_APP_DOCUMENT_TIMEOUT_MS);
    }
  };

  view.addEventListener('message', receive);
  frame.addEventListener('load', onLoad);
  return {
    dispose,
    post: (message: unknown) => port?.postMessage({ message, origin: view.location.origin }),
  };
}
