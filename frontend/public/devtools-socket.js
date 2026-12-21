// Runs ahead of DevTools' own scripts in the Inspector window. DevTools opens its WebSocket with no subprotocols, and the
// daemon takes the session token only as one, so this adds it. The token stays out of the address.
// On a Paired device (a page from the Remote port) it adds a fresh Socket ticket instead, asked for with the Device
// token; a WebSocket is made synchronously, so the ask is a synchronous request.
// The protocol name is WS_PROTOCOL in shared/src/ws.ts and the keys are KEY and DEVICE_KEY in frontend/src/lib/session.ts.
(() => {
  const PROTOCOL = 'ops-console';
  const KEY = 'ops-console.token';
  const DEVICE_KEY = 'ops-console.device-token';
  const INSPECTOR = /^\/browser\/[^/]+\/devtools$/;
  const host = window.location.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const loopback = host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
  const ticket = () => {
    const device = localStorage.getItem(DEVICE_KEY);
    if (device === null) return null;
    const request = new XMLHttpRequest();
    request.open('POST', '/api/socket-tickets', false);
    request.setRequestHeader('Authorization', `Bearer ${device}`);
    try {
      request.send();
      return request.status >= 200 && request.status < 300 ? JSON.parse(request.responseText).data.ticket : null;
    } catch {
      return null;
    }
  };
  const Plain = window.WebSocket;
  window.WebSocket = class extends Plain {
    constructor(url, protocols) {
      const target = new URL(url, window.location.href);
      const inspector = target.host === window.location.host && INSPECTOR.test(target.pathname);
      const credential = !inspector ? null : loopback ? localStorage.getItem(KEY) : ticket();
      super(url, credential !== null ? [PROTOCOL, credential] : protocols);
    }
  };
})();
