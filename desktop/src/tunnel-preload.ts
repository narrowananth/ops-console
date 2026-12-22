import { contextBridge, ipcRenderer } from 'electron';
import { TUNNEL_OPEN_CHANNEL, TUNNEL_TICKET_CHANNEL, TUNNEL_TICKET_REPLY_CHANNEL } from './channels';

let tickets: (() => Promise<string | null>) | null = null;

ipcRenderer.on(TUNNEL_TICKET_CHANNEL, (_event, id: unknown) => {
  if (typeof id !== 'number') return;
  const source = tickets;
  void (source ? source() : Promise.resolve(null))
    .catch(() => null)
    .then((ticket) => ipcRenderer.send(TUNNEL_TICKET_REPLY_CHANNEL, id, typeof ticket === 'string' ? ticket : null));
});

/**
 * `window.opsConsoleTunnel`, all a paired console's page gets from the app: a Preview tunnel to a loopback port of
 * that console's machine, answered with its address here. `ticket` gives one Socket ticket per connection; the Device token never leaves the page.
 */
contextBridge.exposeInMainWorld('opsConsoleTunnel', {
  open(port: number, ticket: () => Promise<string | null>): Promise<{ url: string } | { error: string }> {
    tickets = ticket;
    return ipcRenderer.invoke(TUNNEL_OPEN_CHANNEL, port);
  },
});
