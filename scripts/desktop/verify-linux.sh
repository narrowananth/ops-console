#!/bin/sh
# Installs the desktop app's deb with apt, opens the installed app and then the AppImage on a virtual display, and
# removes the deb. Fails when either shows no window or closes within 15 seconds. Needs sudo; run it as a normal user,
# since Chromium has no sandbox as root.
#   sh scripts/desktop/verify-linux.sh <folder with the packages> <x64 | arm64>
set -eu

out=$(cd "$1" && pwd)
case $2 in
  x64) deb=$out/ops-console-desktop-linux-amd64.deb appimage=$out/ops-console-desktop-linux-x86_64.AppImage ;;
  arm64) deb=$out/ops-console-desktop-linux-arm64.deb appimage=$out/ops-console-desktop-linux-arm64.AppImage ;;
  *) echo "no Linux package for $2" >&2; exit 1 ;;
esac

fail() {
  echo "verify-linux: $*" >&2
  exit 1
}

# Ubuntu's own setting, which some runner images turn off: an app without an AppArmor profile gets no user namespace.
if [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then
  sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
fi

sudo apt-get update -qq
# The deb goes in alone and first, so a library it does not name is missing here as on the operator's machine.
sudo apt-get install -y -qq --no-install-recommends "$deb"
missing=$(ldd '/opt/Ops Console/ops-console-desktop' | grep 'not found' || true)
[ -z "$missing" ] || fail "the deb does not name every library the app needs: $missing"
[ "$(cat '/opt/Ops Console/resources/package-type')" = deb ] || fail 'the installed app would not update itself as a deb'
sudo apt-get install -y -qq --no-install-recommends fuse3 x11-utils xvfb

export DISPLAY=:97
Xvfb "$DISPLAY" -screen 0 1280x800x24 >/dev/null 2>&1 &
display=$!
trap 'kill "$display" 2>/dev/null || true' EXIT
sleep 2

opens() {
  "$1" >app.log 2>&1 &
  app=$!
  sleep 15
  if ! kill -0 "$app" 2>/dev/null; then
    cat app.log
    fail "$1 closed within 15 seconds"
  fi
  if ! xwininfo -root -tree | grep -q '"Ops Console"'; then
    cat app.log
    fail "$1 shows no window"
  fi
  kill "$app"
  wait "$app" 2>/dev/null || true
  echo "$1 opens"
}

cd "$(mktemp -d)"
opens /usr/bin/ops-console-desktop
cp "$appimage" app.AppImage
chmod +x app.AppImage
opens ./app.AppImage

sudo apt-get remove -y -qq ops-console-desktop
[ ! -e '/opt/Ops Console/ops-console-desktop' ] || fail 'apt left the app in place'
echo 'the deb installs, opens and goes; the AppImage opens'
