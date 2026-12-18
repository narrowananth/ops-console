#!/bin/sh
# Stands in for the installed `ops-console` command in development: `mcp-exec`, `google-mcp`, `hosted-mcp` and
# `console-mcp` run from source.
# It runs on the dev app's Node when `pnpm dev` built one, as the installed launcher runs on the app's, so the
# Keychain items the daemon holds open for it without asking.
dir=$(dirname "$0")
node="$dir/../.data/Ops Console (dev).app/Contents/MacOS/Ops Console (dev)"
[ -x "$node" ] || node=node
# The dev daemon's Keychain items, not the installed app's.
export OPS_CONSOLE_KEYCHAIN_SERVICE=ops-console-dev
# Claude starts it from the session's folder, so tsx is told where the backend's tsconfig is (Nest's decorators).
entry=main.ts
case ${1:-} in
  mcp-exec | google-mcp | hosted-mcp | console-mcp)
    # As the installed launcher: no loader variable a caller set runs beside the Keychain secrets.
    unset NODE_OPTIONS NODE_PATH
    for name in $(env | sed -n 's/^\(DYLD_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$name"; done
    entry=$1.ts
    shift
    ;;
esac
exec "$node" "$dir/../node_modules/tsx/dist/cli.mjs" --tsconfig "$dir/../tsconfig.json" "$dir/../src/$entry" "$@"
