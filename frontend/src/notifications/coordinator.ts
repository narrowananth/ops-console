import type { Session } from '@ops-console/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { type NavigateFunction, useLocation, useNavigate } from 'react-router-dom';
import { playChime, unlockChime } from '../lib/chime';
import { desktopBridge } from '../lib/desktop';
import { useLiveEvent } from '../lib/live';
import { queryKeys } from '../lib/queries';
import { sessionPath } from '../workspace/links';
import { setNotificationBadge } from './badge';
import {
  type AttentionStatus,
  createNotificationGate,
  endingOf,
  type GateOptions,
  NOTIFICATION_TITLES,
  type NotificationKind,
  notificationTag,
} from './gate';
import {
  isSessionPoppedOut,
  isSessionWindowFocused,
  revealSessionWindow,
  watchSessionWindows,
} from './session-windows';
import {
  hasDesktopNotifications,
  hasNotificationSound,
  readInAppNotifications,
  readNotificationMode,
  readOnlyNeedsYou,
  useInAppNotifications,
  useNotificationMode,
} from './settings';
import { type ToastTone, useNotificationToasts } from './toasts';

/** The Session open on the Sessions page of this window; null on any other page. */
export function openSessionId(): string | null {
  if (window.location.pathname !== '/sessions') return null;
  return new URLSearchParams(window.location.search).get('session');
}

const isWindows = () => /^win/i.test(navigator.platform);
const windowFocused = () => document.visibilityState === 'visible' && document.hasFocus();

/** The system notifications not yet read, one per Session, kept in step with the badge. */
function createPendingNotifications() {
  const pending = new Map<string, Notification>();
  let sequence = 0;
  const update = () => setNotificationBadge(pending.size);
  return {
    /** A tag no earlier notification of this run of the page used. */
    nextSequence: () => {
      sequence += 1;
      return sequence;
    },
    /** Takes the Session's new notification in place of its earlier one. */
    track(sessionId: string, notification: Notification) {
      pending.get(sessionId)?.close();
      pending.set(sessionId, notification);
      update();
    },
    close(sessionId: string) {
      const notification = pending.get(sessionId);
      if (!notification) return;
      notification.close();
      pending.delete(sessionId);
      update();
    },
    clear() {
      for (const notification of pending.values()) notification.close();
      pending.clear();
      update();
    },
  };
}

/**
 * Turns a Session's events into sounds, in-app toasts and system notifications, and keeps the badge in step with the
 * Sessions whose notification is unread, as t3code's thread notifications. Mounted once, by the main window.
 */
export function useSessionNotifications(): void {
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [mode] = useNotificationMode();
  const [inApp] = useInAppNotifications();
  const navigateRef = useRef<NavigateFunction>(navigate);
  navigateRef.current = navigate;
  const [gate] = useState(createNotificationGate);
  const [pending] = useState(createPendingNotifications);
  /** Titles the events carried, for a Session the lists have not read yet. */
  const [titles] = useState(() => new Map<string, string>());
  const toasts = useNotificationToasts;

  useEffect(watchSessionWindows, []);

  const sessionOf = (id: string): Session | undefined =>
    client.getQueryData<Session[]>(queryKeys.sessions)?.find((one) => one.id === id);

  const open = (sessionId: string) => {
    if (revealSessionWindow(sessionId)) return;
    navigateRef.current(sessionPath(sessionId));
  };

  const present = (sessionId: string, kind: NotificationKind, status: AttentionStatus | 'completed') => {
    const current = readNotificationMode();
    const session = sessionOf(sessionId);
    const name = session?.title || titles.get(sessionId) || 'Session';
    const title = NOTIFICATION_TITLES[status];
    if (hasNotificationSound(current)) playChime(kind);
    // A Session watched in its own focused window needs no toast or system notification.
    if (isSessionWindowFocused(sessionId)) return;
    if (windowFocused()) {
      // The main window shows only a placeholder for a Session in a window of its own.
      if (!readInAppNotifications() || (openSessionId() === sessionId && !isSessionPoppedOut(sessionId))) return;
      const tone: ToastTone = kind === 'completion' ? 'success' : status === 'failed' ? 'error' : 'warning';
      const id = toasts.getState().add({
        sessionId,
        tone,
        title,
        description: name,
        action: {
          label: 'Open Session',
          run: () => {
            toasts.getState().close(id);
            open(sessionId);
          },
        },
      });
      return;
    }
    if (!hasDesktopNotifications(current) || typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;
    const tag = notificationTag(sessionId);
    try {
      const windows = isWindows();
      const notification = new Notification(title, {
        body: name,
        // Windows closes a toast that reuses a tag as soon as it shows, so its click never fires; the Session's
        // earlier one is closed below instead.
        tag: windows ? `${tag}-${pending.nextSequence()}` : tag,
        silent: true,
        // Windows drops clicks once a toast moves into the Notification Center.
        requireInteraction: kind === 'completion' && windows,
      });
      pending.track(sessionId, notification);
      notification.onclick = () => {
        notification.close();
        pending.close(sessionId);
        if (revealSessionWindow(sessionId)) return;
        window.focus();
        navigateRef.current(sessionPath(sessionId));
      };
    } catch {
      // A browser can offer Notification and still refuse one made by the page.
    }
  };

  const options = (sessionId: string, quiet = false): GateOptions => {
    const session = sessionOf(sessionId);
    return {
      archived: session?.archived_at != null,
      silenced: quiet,
    };
  };

  useLiveEvent((event) => {
    const current = readNotificationMode();
    if (current === 'off' && !readInAppNotifications()) return;
    switch (event.event) {
      case 'session.updated': {
        titles.set(event.data.session_id, event.data.title);
        if (event.data.state === 'working' || event.data.state === 'idle') gate.settle(event.data.session_id);
        return;
      }
      case 'approval.requested': {
        const id = event.data.session_id;
        if (id === null) return;
        if (gate.attention(id, `approval:${event.data.approval_id}`, options(id))) present(id, 'input', 'approval');
        return;
      }
      case 'question.asked':
      case 'secret.requested': {
        const id = event.data.session_id;
        if (gate.attention(id, `input:${event.data.request_id}`, options(id))) present(id, 'input', 'input');
        return;
      }
      case 'session.finished': {
        const { session_id: id, message_id: messageId } = event.data;
        const ending = endingOf(event.data.outcome, event.data.status);
        if (ending === null) return;
        if (ending === 'completed') {
          // Only when a Session needs you: a finished turn makes no sound, toast or notification.
          if (readOnlyNeedsYou()) return;
          if (gate.completion(id, messageId, options(id, event.data.started_by === 'console'))) {
            present(id, 'completion', 'completed');
          }
          return;
        }
        if (gate.attention(id, `${ending}:${messageId}`, options(id))) present(id, 'input', ending);
        return;
      }
    }
  });

  // Opening a Session closes its toasts and its unread notification.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('session');
    if (location.pathname !== '/sessions' || id === null) return;
    useNotificationToasts.getState().closeWhere((sessionId) => sessionId === id);
    if (windowFocused()) pending.close(id);
  }, [location.pathname, location.search, pending]);

  // Toasts go when both ways of showing them are off.
  useEffect(() => {
    if (mode === 'off' && !inApp) useNotificationToasts.getState().closeWhere(() => true);
  }, [mode, inApp]);

  // Listeners only some modes need, set again when the mode changes.
  useEffect(() => {
    pending.clear();
    const stops: (() => void)[] = [];
    if (hasDesktopNotifications(mode)) {
      const stopBadge = desktopBridge()?.onNotificationBadgeClear?.(pending.clear);
      window.addEventListener('focus', pending.clear);
      stops.push(() => {
        stopBadge?.();
        window.removeEventListener('focus', pending.clear);
        pending.clear();
      });
    }
    if (hasNotificationSound(mode)) {
      // The desktop app plays without a touch; a browser waits for the operator's first click or key.
      if (desktopBridge()) unlockChime();
      document.addEventListener('pointerdown', unlockChime);
      document.addEventListener('keydown', unlockChime);
      stops.push(() => {
        document.removeEventListener('pointerdown', unlockChime);
        document.removeEventListener('keydown', unlockChime);
      });
    }
    return () => {
      for (const stop of stops) stop();
    };
  }, [mode, pending]);
}
