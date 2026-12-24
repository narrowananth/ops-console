import { nextZoom, type PatchTabBody, type Tab, TabAction } from '@ops-console/shared';
import type { RefObject } from 'react';
import { useCommand } from '../keybindings/commands';
import { latestZoom } from '../lib/queries';

/**
 * The keys of a tab while the Browser panel or a tab's window has the focus (t3code's `preview.*`): reload, the
 * address field, zoom in, out and back to 100%, and Find. `root` holds the toolbar; `change` patches the tab.
 */
export function useTabShortcuts({
  root,
  tab,
  change,
  onFind,
}: {
  root: RefObject<HTMLElement | null>;
  tab: Tab | undefined;
  change: (body: PatchTabBody) => void;
  /** Opens the Find bar; none leaves `mod+f` to the rest of the page. */
  onFind?: () => void;
}): void {
  const zoomTo = (zoom: number) => {
    if (!tab || Math.abs(zoom - latestZoom(tab)) < 0.001) return;
    change({ zoom });
  };
  useCommand('browser.refresh', () => {
    if (!tab) return false;
    change({ action: TabAction.Reload });
  });
  useCommand('browser.focusUrl', () => {
    const field = root.current?.querySelector<HTMLInputElement>('input[aria-label="Address"]');
    if (!field || field.disabled) return false;
    field.focus();
    field.select();
  });
  useCommand('browser.zoomIn', () => {
    if (!tab) return false;
    zoomTo(nextZoom(latestZoom(tab), 1));
  });
  useCommand('browser.zoomOut', () => {
    if (!tab) return false;
    zoomTo(nextZoom(latestZoom(tab), -1));
  });
  useCommand('browser.resetZoom', () => {
    if (!tab) return false;
    zoomTo(1);
  });
  useCommand(
    'browser.find',
    onFind
      ? () => {
          if (!tab) return false;
          onFind();
        }
      : null,
  );
}

/** `1.25` as `125%`. */
export const zoomLabel = (zoom: number): string => `${Math.round(zoom * 100)}%`;
