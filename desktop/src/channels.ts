/** The main process shows a console page in the window: the payload is the page's path. */
export const OPEN_CHANNEL = 'ops-console:open';
/** The page listens for OPEN_CHANNEL; until it says so, a page to show reloads the window at that path. */
export const READY_CHANNEL = 'ops-console:ready';
/** The page lost its session token, as after a daemon restart: the app signs it in again. */
export const SIGN_IN_CHANNEL = 'ops-console:sign-in';
/** Try again on the status page: attach to the daemon again, starting it if needed. */
export const RETRY_CHANNEL = 'ops-console:retry';
/** The quit keys went down or up: the page shows or hides its hint. The payload is a `QuitShortcutHint`. */
export const QUIT_HINT_CHANNEL = 'ops-console:quit-hint';
/** Reads the Quit shortcut setting (invoke). */
export const QUIT_MODE_GET_CHANNEL = 'ops-console:quit-mode-get';
/** Saves the Quit shortcut setting (invoke); the payload is a `QuitShortcutMode`. */
export const QUIT_MODE_SET_CHANNEL = 'ops-console:quit-mode-set';
/** A web page the OS handed the app as the default browser; and the page saying it can take them. */
export const WEB_LINK_CHANNEL = 'ops-console:web-link';
export const WEB_LINK_READY_CHANNEL = 'ops-console:web-link-ready';
/** The Desktop app's own updates: read, checked, downloaded, installed, moved to a track; and their state as it moves. */
export const UPDATES_CHANNEL = 'ops-console:updates';
export const UPDATES_STATE_CHANNEL = 'ops-console:updates-state';
/** Settings › About › ops-console command. */
export const CLI_CHANNEL = 'ops-console:cli';
/** The Custom frontend: its state, back to the bundled UI, the picker. */
export const FRONTEND_CHANNEL = 'ops-console:frontend';
/** Brings a window the page opened (a Session window) to the front, by its name. */
export const REVEAL_CHANNEL = 'ops-console:reveal-window';
/** Restarts the daemon through the installed command. */
export const RESTART_DAEMON_CHANNEL = 'ops-console:restart-daemon';
/** The page's count of Sessions with an unread notification (invoke); the app sends it back empty when it cleared it. */
export const NOTIFICATION_BADGE_CHANNEL = 'ops-console:notification-badge';
/** The page's theme, `light` or `dark`: the window buttons on its bar take its colours. */
export const WINDOW_BAR_THEME_CHANNEL = 'ops-console:window-bar-theme';
/** The OS's preferred interface languages and its regional locale (sync): the page's System default language and times. */
export const SYSTEM_LOCALES_CHANNEL = 'ops-console:system-locales';
/** Settings › General › SnapShot: its state, the switch, a take (Take without text), System Settings (invoke). */
export const SNAPSHOT_CHANNEL = 'ops-console:snapshot';
/** A SnapShot's capture, missing permission or failure, to the main window's page. */
export const SNAPSHOT_EVENT_CHANNEL = 'ops-console:snapshot-event';
/** The facts of a right click, to the page that draws the text-field menu; and the action it picked, back. */
export const TEXT_MENU_CHANNEL = 'ops-console:text-menu';
export const TEXT_MENU_ACTION_CHANNEL = 'ops-console:text-menu-action';
/** A file row dragged out of the page: the app starts the OS drag with that file. */
export const DRAG_OUT_CHANNEL = 'ops-console:drag-out';
/** The console's interface language: the app's menus, dialogs and spelling follow it. */
export const LANGUAGE_CHANNEL = 'ops-console:language';
/** Whether a middle click pastes the primary selection, as the Linux desktop sets it (sync). */
export const PRIMARY_PASTE_CHANNEL = 'ops-console:primary-paste';
/** A paired console's page opens a Preview tunnel to one of its loopback ports (invoke); the answer is the local port. */
export const TUNNEL_OPEN_CHANNEL = 'ops-console:tunnel-open';
/** The app asks a paired console's page for a Socket ticket for one tunnel connection; the page answers on the reply. */
export const TUNNEL_TICKET_CHANNEL = 'ops-console:tunnel-ticket';
export const TUNNEL_TICKET_REPLY_CHANNEL = 'ops-console:tunnel-ticket-reply';
