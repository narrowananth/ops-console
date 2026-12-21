import { z } from 'zod';

/** What a page sends: the count of Sessions with an unread notification, and the overlay Windows draws for it. */
export const notificationBadgeSchema = z.object({
  count: z.number().int().min(0).max(2_147_483_647),
  image: z
    .string()
    .max(16_384)
    .regex(/^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i)
    .nullable(),
});

export type NotificationBadge = z.infer<typeof notificationBadgeSchema>;

/** What the badge touches in Electron, so the rules can be tested without it. */
export type BadgeTarget = {
  platform: NodeJS.Platform;
  /** An app window has the focus: the operator is looking, so the badge clears. */
  focused: () => boolean;
  /** macOS and Linux: the dock or launcher count. */
  setBadgeCount: (count: number) => void;
  /** Windows: each window's taskbar overlay, with what a screen reader says of it. */
  setOverlay: (image: string | null, description: string) => void;
};

/** Shows the badge as t3code's desktop app does: nothing while a window has the focus. */
export function applyNotificationBadge(target: BadgeTarget, badge: NotificationBadge): void {
  const count = target.focused() ? 0 : badge.count;
  if (target.platform === 'win32') {
    target.setOverlay(count > 0 ? badge.image : null, count > 0 ? `${count} Sessions with new notifications` : '');
  } else if (target.platform === 'darwin' || target.platform === 'linux') {
    target.setBadgeCount(count);
  }
}
