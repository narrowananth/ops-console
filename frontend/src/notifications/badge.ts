import { desktopBridge } from '../lib/desktop';

/** Set on the badge icon this module adds, and on the page's own icon while the badge stands in for it. */
export const BADGE_ATTR = 'data-notification-badge';
/** The `rel` the page's own icon carries while the badge shows, so the browser draws the badge. */
export const HIDDEN_ICON_REL = 'x-unbadged-icon';

let badge: HTMLLinkElement | null = null;

/** A red disc with the count, `9+` past nine, as t3code draws it; null where no canvas can draw. */
function drawBadge(count: number): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#e5484d';
  context.beginPath();
  context.arc(32, 32, 28, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = 'white';
  context.font = `600 ${count > 9 ? 30 : 40}px "Segoe UI", sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(count > 9 ? '9+' : String(count), 32, 34);
  return canvas.toDataURL('image/png');
}

/**
 * Shows how many Sessions have an unread notification: on the browser tab's icon, or in the desktop app on the dock
 * (macOS, Linux) or as the taskbar overlay (Windows). Zero takes it away.
 */
export function setNotificationBadge(count: number): void {
  const bridge = desktopBridge();
  const windows = /^win/i.test(navigator.platform);
  const image = count > 0 && (!bridge || windows) ? drawBadge(count) : null;
  if (!bridge) {
    const own = document.querySelector<HTMLLinkElement>(`link[rel="icon"]:not([${BADGE_ATTR}])`);
    if (image) {
      if (badge === null) {
        badge = document.createElement('link');
        badge.rel = 'icon';
        badge.type = 'image/png';
        badge.setAttribute('sizes', '64x64');
        badge.setAttribute(BADGE_ATTR, 'badge');
        // The browser draws the last icon it trusts; the page's own steps aside until the badge goes.
        if (own) {
          own.rel = HIDDEN_ICON_REL;
          own.setAttribute(BADGE_ATTR, 'own');
        }
        document.head.append(badge);
      }
      badge.href = image;
    } else if (badge !== null) {
      badge.remove();
      badge = null;
      const hidden = document.querySelector<HTMLLinkElement>(`link[${BADGE_ATTR}="own"]`);
      if (hidden) {
        hidden.rel = 'icon';
        hidden.removeAttribute(BADGE_ATTR);
      }
    }
  }
  void bridge?.setNotificationBadge?.({ count, image }).catch(() => undefined);
}

/** The tab's own icon, whether or not the badge stands in for it now. */
export const pageIcon = () =>
  document.querySelector<HTMLLinkElement>(`link[rel="icon"]:not([${BADGE_ATTR}]), link[${BADGE_ATTR}="own"]`);
