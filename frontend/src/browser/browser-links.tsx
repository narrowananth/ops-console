import { LinkTarget } from '@ops-console/shared';
import { createContext, useContext } from 'react';
import { useBrowserSetting } from '../lib/browser-queries';
import { isLoopbackUrl, isWebUrl } from './loopback';

/**
 * How a link in a Session's conversation opens in that Session's Browser panel. A Session view provides it when the
 * Session has a Browser button; with none, every link opens in a new tab of the operator's browser.
 */
const BrowserLinks = createContext<((url: string) => void) | null>(null);

export const BrowserLinksProvider = BrowserLinks.Provider;

export function useBrowserPanel(): { open: (url: string) => void } | null {
  const open = useContext(BrowserLinks);
  return open === null ? null : { open };
}

/**
 * Whether a link in the conversation opens in the Browser panel, by Settings › Browser's "Open links in": a page on
 * this machine (the default), every web link, or none.
 */
export function useOpensInPanel(): (url: string) => boolean {
  const target = useBrowserSetting().data?.open_links_in ?? LinkTarget.Loopback;
  return (url) =>
    target === LinkTarget.Panel ? isWebUrl(url) : target === LinkTarget.Loopback ? isLoopbackUrl(url) : false;
}
