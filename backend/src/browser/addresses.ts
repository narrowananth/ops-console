import { CONSOLE_PORTS } from '@ops-console/shared';
import type { Frame, Page } from 'playwright-core';

/** Where this process's daemon listens: `OPS_CONSOLE_PORT` moves it off `CONSOLE_PORTS`. */
const listening = new Set<number>();

/** Counts `port` as the console's own until the returned function is called. */
export function holdConsolePort(port: number): () => void {
  listening.add(port);
  return function releaseConsolePort() {
    listening.delete(port);
  };
}

export const isConsolePort = (port: number): boolean =>
  listening.has(port) || (CONSOLE_PORTS as readonly number[]).includes(port);

const LOOPBACK = new Set(['localhost', '[::1]', '::1']);

export const isLoopbackHost = (host: string): boolean => {
  const name = host.toLowerCase();
  return LOOPBACK.has(name) || name.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(name);
};

/**
 * Reads what the operator typed: a URL, `host:port`, or a bare port. Returns null for a scheme other than http or https,
 * or when nothing parses.
 */
export function normalizeAddress(input: string): string | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  if (/^\d{1,5}$/.test(text)) return Number(text) >= 1 && Number(text) <= 65535 ? `http://localhost:${text}/` : null;
  const withScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  let candidate = text;
  if (withScheme) {
    if (withScheme !== 'http' && withScheme !== 'https') return null;
  } else {
    // `localhost:5173` looks like a scheme to the URL parser; `javascript:x` and `mailto:x` are real ones.
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/:]+:\d+([/?#]|$)/.test(text)) return null;
    const host = /^\[[^\]]*\]/.exec(text)?.[0] ?? text.split(/[:/?#]/, 1)[0] ?? '';
    candidate = `${isLoopbackHost(host) ? 'http' : 'https'}://${text}`;
  }
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The agent's reach: a loopback host, and not one of the console's own ports. */
export function agentMayOpen(address: string): boolean {
  try {
    const url = new URL(address);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (!isLoopbackHost(url.hostname)) return false;
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    return !isConsolePort(port);
  } catch {
    return false;
  }
}

export const hostOf = (address: string): string => (URL.canParse(address) && new URL(address).hostname) || address;

/** Why the agent may not touch this address, or null when it may. Blank tabs are fine. */
export function refusal(address: string, what = 'tab'): string | null {
  if (!address) return null;
  if (agentMayOpen(address)) return null;
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url && isLoopbackHost(url.hostname) && isConsolePort(Number(url.port))) {
    return `This ${what} is on the console's own port :${url.port}. Agent tools do not work on the console.`;
  }
  return `This ${what} is on ${hostOf(address)}. Agent tools work on loopback pages.`;
}

const isBlank = (url: string): boolean => !url || url === 'about:blank';

/** The last address a frame showed that was not blank. */
const lastShown = new WeakMap<Frame, string>();

/** Called each time a frame shows another page. */
export function noteFrame(frame: Frame): void {
  if (!isBlank(frame.url())) lastShown.set(frame, frame.url());
}

/** What a frame shows. An emptied one counts as the page it had: that site's other frames can still write in it. */
export const frameAddress = (frame: Frame): string =>
  isBlank(frame.url()) ? (lastShown.get(frame) ?? '') : frame.url();

/** Why the agent may not read or act in this frame, or null when it may. A blank or inline frame follows the page around it. */
export function frameRefusal(frame: Frame): string | null {
  const parent = frame.parentFrame();
  if (!parent) return null;
  const url = frameAddress(frame);
  const inline = !url || url === 'about:srcdoc';
  // A blob page belongs to the origin that made it.
  const own = inline ? null : refusal(url.startsWith('blob:') ? new URL(url).origin : url, 'frame');
  return frameRefusal(parent) ?? own;
}

/** The frames closed to the agent, each with the refusal; a frame inside one of them is left out. */
export const closedFrames = (page: Page): { frame: Frame; reason: string }[] =>
  page.frames().flatMap((frame) => {
    const reason = frameRefusal(frame);
    const parent = frame.parentFrame();
    return reason && parent && !frameRefusal(parent) ? [{ frame, reason }] : [];
  });
