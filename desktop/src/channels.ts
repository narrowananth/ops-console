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
