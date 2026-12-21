import { describe, expect, it } from 'vitest';
import { applyNotificationBadge, type BadgeTarget, notificationBadgeSchema } from '../src/notification-badge';

const IMAGE = 'data:image/png;base64,iVBORw0KGgo=';

function target(platform: NodeJS.Platform, focused = false) {
  const seen: { counts: number[]; overlays: [string | null, string][] } = { counts: [], overlays: [] };
  const into: BadgeTarget = {
    platform,
    focused: () => focused,
    setBadgeCount: (count) => seen.counts.push(count),
    setOverlay: (image, description) => seen.overlays.push([image, description]),
  };
  return { into, seen };
}

describe('the notification badge', () => {
  it('counts on the dock on macOS and Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const { into, seen } = target(platform);
      applyNotificationBadge(into, { count: 3, image: null });
      expect(seen).toEqual({ counts: [3], overlays: [] });
    }
  });

  it('draws the overlay on Windows and names the count for a screen reader', () => {
    const { into, seen } = target('win32');
    applyNotificationBadge(into, { count: 2, image: IMAGE });
    applyNotificationBadge(into, { count: 0, image: null });
    expect(seen.overlays).toEqual([
      [IMAGE, '2 Sessions with new notifications'],
      [null, ''],
    ]);
  });

  it('shows nothing while an app window has the focus', () => {
    const { into, seen } = target('darwin', true);
    applyNotificationBadge(into, { count: 4, image: null });
    expect(seen.counts).toEqual([0]);
  });

  it('takes only a count and a PNG data address from the page', () => {
    expect(notificationBadgeSchema.safeParse({ count: 1, image: IMAGE }).success).toBe(true);
    expect(notificationBadgeSchema.safeParse({ count: -1, image: null }).success).toBe(false);
    expect(notificationBadgeSchema.safeParse({ count: 1, image: 'https://example.com/a.png' }).success).toBe(false);
    expect(
      notificationBadgeSchema.safeParse({ count: 1, image: `data:image/png;base64,${'A'.repeat(20_000)}` }).success,
    ).toBe(false);
  });
});
