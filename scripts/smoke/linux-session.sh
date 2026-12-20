#!/bin/sh
# Runs a command in a D-Bus session with an unlocked GNOME Keyring, which a desktop login gives and a CI runner or a
# container lacks: the Secret Service the daemon keeps secrets in on Linux.
#   sh scripts/smoke/linux-session.sh <command> [args...]
# Needs dbus, dbus-x11 and gnome-keyring; secret-tool (libsecret-tools) lets e2e.mjs look in the store.
set -eu
if [ -z "${OPS_CONSOLE_SMOKE_SESSION:-}" ]; then
  export OPS_CONSOLE_SMOKE_SESSION=1
  exec dbus-run-session -- sh "$0" "$@"
fi
# A password on stdin makes the login keyring and unlocks it; an empty one makes the daemon ask through a dialog, which a
# session with no display cannot show. The keyring lives only as long as this throwaway session's home.
eval "$(printf 'ops-console-smoke' | gnome-keyring-daemon --unlock --components=secrets)"
export GNOME_KEYRING_CONTROL
exec "$@"
