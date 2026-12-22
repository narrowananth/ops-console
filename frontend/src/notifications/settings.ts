import { z } from 'zod';
import { readStored, storedKeys, useStored, writeStored } from '../lib/remember';

/** What a Session's event does in this browser, as t3code's `notificationMode`. */
export const NOTIFICATION_MODES = ['off', 'notifications', 'sound', 'notifications-and-sound'] as const;
export type NotificationMode = (typeof NOTIFICATION_MODES)[number];
export const notificationModeSchema = z.enum(NOTIFICATION_MODES);

export const NOTIFICATION_MODE_LABELS: Record<NotificationMode, string> = {
  off: 'Off',
  notifications: 'Notifications only',
  sound: 'Sound only',
  'notifications-and-sound': 'Notifications with sound',
};

export const hasNotificationSound = (mode: NotificationMode) => mode === 'sound' || mode === 'notifications-and-sound';
export const hasDesktopNotifications = (mode: NotificationMode) =>
  mode === 'notifications' || mode === 'notifications-and-sound';

export const MODE_KEY = 'notify.mode';
/** Set once the choices this browser made before the mode existed have been read into it. */
const MIGRATED_KEY = 'notify.mode-migrated';
export const IN_APP_KEY = 'notify.in-app';
export const SCREEN_READER_KEY = 'a11y.announcements';
export const WINDOW_TITLE_KEY = 'a11y.window-title';

/** What the open Session tells a screen reader: its status, plus the agent's messages, plus each step. */
export const SCREEN_READER_LEVELS = ['status', 'messages', 'everything'] as const;
export type ScreenReaderLevel = (typeof SCREEN_READER_LEVELS)[number];
export const screenReaderLevelSchema = z.enum(SCREEN_READER_LEVELS);
export const SCREEN_READER_LABELS: Record<ScreenReaderLevel, string> = {
  status: 'Status only',
  messages: 'Status and messages',
  everything: 'Everything',
};

/** The keys of the chime switch and the two run alerts the mode replaced. */
const OLD_CHIME_KEY = 'notify.sound';
const OLD_NEEDS_KEY = 'agent-runs.alert-needs-you';
const OLD_ENDS_KEY = 'agent-runs.alert-ends';
const flag = z.boolean();

/**
 * The mode from what this browser chose before it existed. A browser that has used the console keeps its chime, which
 * was on unless turned off, and its run alerts; a browser new to the console starts Off, as t3code does.
 */
export function migrateNotificationMode(): void {
  if (readStored(MIGRATED_KEY, flag, false)) return;
  const used = storedKeys().length > 0;
  writeStored(MIGRATED_KEY, true, false);
  if (!used || storedKeys().includes(MODE_KEY)) return;
  const sound = readStored(OLD_CHIME_KEY, flag, true);
  const alerts = readStored(OLD_NEEDS_KEY, flag, false) || readStored(OLD_ENDS_KEY, flag, false);
  const mode: NotificationMode =
    sound && alerts ? 'notifications-and-sound' : sound ? 'sound' : alerts ? 'notifications' : 'off';
  writeStored(MODE_KEY, mode, 'off');
}

/** Only when a Session needs you: a completed turn stays quiet. Off by default. */
export const NEEDS_YOU_ONLY_KEY = 'notify.needs-you-only';
/** Device join requests: the alert and the card for a device asking to connect. On by default. */
export const DEVICE_REQUESTS_KEY = 'notify.device-requests';
/** Until when Not now or Deny keeps join requests quiet in this browser, as epoch milliseconds. */
export const DEVICE_REQUESTS_MUTED_KEY = 'notify.device-requests-muted-until';
/** How long Not now or Deny mutes join requests. */
export const DEVICE_REQUESTS_MUTE_MS = 24 * 60 * 60_000;
const epoch = z.number().int().nonnegative();

export const readNeedsYouOnly = () => readStored(NEEDS_YOU_ONLY_KEY, flag, false);
export const useNeedsYouOnly = () => useStored(NEEDS_YOU_ONLY_KEY, flag, false);
export const useDeviceRequestAlerts = () => useStored(DEVICE_REQUESTS_KEY, flag, true);
export const useDeviceRequestsMutedUntil = () => useStored(DEVICE_REQUESTS_MUTED_KEY, epoch, 0);

/** Whether a device asking to connect may alert in this browser at `now`: the switch is on and no mute runs. */
export function deviceRequestsAlert(now: number): boolean {
  return readStored(DEVICE_REQUESTS_KEY, flag, true) && readStored(DEVICE_REQUESTS_MUTED_KEY, epoch, 0) <= now;
}

/** Not now or Deny: join requests stay quiet here for 24 hours. */
export function muteDeviceRequests(now: number): void {
  writeStored(DEVICE_REQUESTS_MUTED_KEY, now + DEVICE_REQUESTS_MUTE_MS, 0);
}

export const readNotificationMode = () => readStored(MODE_KEY, notificationModeSchema, 'off');
export const readInAppNotifications = () => readStored(IN_APP_KEY, flag, false);

export const useNotificationMode = () => useStored(MODE_KEY, notificationModeSchema, 'off');
export const useInAppNotifications = () => useStored(IN_APP_KEY, flag, false);
export const useScreenReaderLevel = () => useStored(SCREEN_READER_KEY, screenReaderLevelSchema, 'status');
export const useScreenReaderWindowTitle = () => useStored(WINDOW_TITLE_KEY, flag, false);
