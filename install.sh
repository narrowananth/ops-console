#!/bin/sh
# Installs ops-console for the current user: curl -fsSL <install url> | sh
#
# OPS_CONSOLE_CHANNEL       stable (the default) or nightly: the track whose newest release installs
# OPS_CONSOLE_VERSION       install this version instead of the track's newest
# OPS_CONSOLE_RELEASE_URL   fetch the release files from this folder instead of GitHub
# OPS_CONSOLE_NO_LINK       make no link in ~/.local/bin, add nothing to PATH and print no PATH hint
# OPS_CONSOLE_NO_ADMIN      turn Administrator access off (`ops-console admin off`); it stays off until `ops-console admin on`
# OPS_CONSOLE_DESKTOP       1 installs the desktop app too without asking; OPS_CONSOLE_NO_DESKTOP skips the question
# OPS_CONSOLE_NO_OPEN       leave the console closed after the first install
# OPS_CONSOLE_STALL_SECONDS try a download again once it stands still this long (30)
# OPS_CONSOLE_PROGRESS      show download progress outside a terminal too, as the desktop app does
#
# Administrator access is on unless turned off. In a terminal the first install asks for the sudo password; with none,
# it waits, and the first `ops-console start` in a terminal asks. A first install in a terminal at the machine (not over
# SSH, not headless) also offers the desktop app and opens the console once it runs.
#
# Needs no sudo and writes only under $HOME.
set -eu

repo=narrowananth/ops-console
install_dir=$HOME/.ops-console
bin_dir=$HOME/.local/bin

fail() {
  echo "ops-console install: $*" >&2
  exit 1
}

# The folder this runs from may be gone, and every command below would complain about it.
cd "$HOME"

# Prints a byte count in MB.
megabytes() {
  awk -v bytes="$1" 'BEGIN { printf "%.0f MB", bytes / 1048576 }'
}

# Prints the size of the file at a URL, or nothing when the server does not say.
remote_size() {
  curl -fsSIL --connect-timeout 20 --max-time 30 "$1" 2>/dev/null |
    tr -d '\r' | awk '/^HTTP/ { ok = $2 == 200; size = 0 } ok && tolower($1) == "content-length:" { size = $2 } END { if (size > 0) print size }'
}

# Downloads a URL to a file. In a terminal it shows a progress bar; elsewhere only errors print. A connection that drops
# or stands still is tried again from the byte it reached.
stall=${OPS_CONSOLE_STALL_SECONDS:-30}
tries=5
download() {
  url=$1 dest=$2 try=1 meter=-sS
  case $url in file:*) ;; *) if [ -t 2 ] || [ -n "${OPS_CONSOLE_PROGRESS:-}" ]; then meter=--progress-bar; fi ;; esac
  while :; do
    status=0
    http=$(curl -fL "$meter" -C - --connect-timeout 20 --speed-limit 1024 --speed-time "$stall" \
      -w '%{http_code}' -o "$dest" "$url") || status=$?
    [ "$status" -ne 0 ] || return 0
    # A missing file, a refused request and a full disk stay as they are however often they are tried.
    case $status/$http in
      # The server cannot resume from this byte: start over.
      33/* | 22/416) reason="the server cannot resume"; rm -f "$dest" ;;
      22/429 | 22/5*) reason="the server answered $http" ;;
      22/*) reason="the server answered $http"; break ;;
      23/*) reason="the file could not be written; check the free disk space"; break ;;
      3/* | 37/*) reason="there is no such file"; break ;;
      28/*) reason="the connection stalled" ;;
      *) reason="the connection failed" ;;
    esac
    [ "$try" -lt "$tries" ] || break
    try=$((try + 1))
    got=0
    if [ -f "$dest" ]; then got=$(wc -c <"$dest"); fi
    echo "$reason; trying again from $(megabytes "$got") (try $try of $tries)" >&2
    sleep 2
  done
  echo "could not download $url: $reason" >&2
  return 1
}

sha256() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{ print $1 }'
  else
    sha256sum "$1" | awk '{ print $1 }'
  fi
}

# Names a release file and its size, then downloads it into the work folder.
fetch_release_file() {
  size=$(remote_size "$base/$1")
  echo "Downloading $1${size:+ ($(megabytes "$size"))}"
  download "$base/$1" "$work/$1"
}

os=$(uname -s)
cpu=$(uname -m)
# A shell running under Rosetta reads x86_64 on an Apple silicon Mac: install the arm64 build there.
if [ "$os/$cpu" = Darwin/x86_64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  cpu=arm64
fi
case "$os/$cpu" in
  Darwin/arm64) platform=darwin arch=arm64 ;;
  Darwin/x86_64) platform=darwin arch=x64 ;;
  Linux/x86_64) platform=linux arch=x64 ;;
  Linux/aarch64 | Linux/arm64) platform=linux arch=arm64 ;;
  *) fail "unsupported platform $os $cpu; ops-console runs on macOS (Apple silicon or Intel) and on Linux (x86_64 or arm64)" ;;
esac

if [ "$platform" = darwin ]; then
  # The bundled Node and its native modules are built for macOS 13.5 and later.
  macos=$(sw_vers -productVersion)
  major=$(echo "$macos" | cut -d. -f1)
  minor=$(echo "$macos.0" | cut -d. -f2)
  if [ "$major" -lt 13 ] || { [ "$major" -eq 13 ] && [ "$minor" -lt 5 ]; }; then
    fail "ops-console needs macOS 13.5 or later; this Mac runs $macos"
  fi
else
  # The bundled Node and its native modules link against glibc.
  if ls /lib/ld-musl-* >/dev/null 2>&1 || ldd --version 2>&1 | grep -qi musl; then
    fail "unsupported platform $os $cpu with musl libc (such as Alpine); ops-console runs on glibc Linux"
  fi
fi

channel=${OPS_CONSOLE_CHANNEL:-stable}
case $channel in
  stable | nightly) ;;
  *) fail "OPS_CONSOLE_CHANNEL must be stable or nightly" ;;
esac

# The newest nightly's tag, from the pointer the nightly job keeps (no API quota), else the API's release list.
newest_nightly() {
  tag=$(curl -fsSL "https://github.com/$repo/releases/download/update-feed/nightly.json" 2>/dev/null |
    sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"v\{0,1\}\([^"]*-nightly\.[0-9]\{8\}\.[0-9]*\)".*/\1/p' | head -n 1)
  if [ -z "$tag" ]; then
    tag=$(curl -fsSL "https://api.github.com/repos/$repo/releases?per_page=100" 2>/dev/null |
      sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"v\{0,1\}\([^"]*-nightly\.[0-9]\{8\}\.[0-9]*\)".*/\1/p' | head -n 1)
  fi
  [ -n "$tag" ] || fail "could not find a nightly release; set OPS_CONSOLE_VERSION"
  echo "$tag"
}

if [ -n "${OPS_CONSOLE_RELEASE_URL:-}" ]; then
  base=$OPS_CONSOLE_RELEASE_URL
elif [ -n "${OPS_CONSOLE_VERSION:-}" ]; then
  base=https://github.com/$repo/releases/download/v$OPS_CONSOLE_VERSION
elif [ "$channel" = nightly ]; then
  base=https://github.com/$repo/releases/download/v$(newest_nightly)
else
  base=https://github.com/$repo/releases/latest/download
fi
tarball=ops-console-$platform-$arch.tar.gz

mkdir -p "$install_dir/versions"
work=$(mktemp -d "$install_dir/.install.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

download "$base/checksums.txt" "$work/checksums.txt" || fail "nothing was installed; check the connection and run this again"
fetch_release_file "$tarball" || fail "nothing was installed; check the connection and run this again"

expected=$(awk -v file="$tarball" '$2 == file { print $1 }' "$work/checksums.txt")
[ -n "$expected" ] || fail "checksums.txt has no entry for $tarball"
echo "Checking the download"
[ "$expected" = "$(sha256 "$work/$tarball")" ] || fail "checksum mismatch for $tarball; nothing was installed"

echo "Unpacking"
mkdir "$work/unpacked"
tar -xzf "$work/$tarball" -C "$work/unpacked" || fail "could not unpack $tarball; check the free disk space. Nothing was installed"
version=$(cat "$work/unpacked/VERSION")
[ -n "$version" ] || fail "$tarball has no VERSION"

previous=
if [ -L "$install_dir/current" ]; then
  previous=$(basename "$(readlink "$install_dir/current")")
fi

rm -rf "$install_dir/versions/$version"
mv "$work/unpacked" "$install_dir/versions/$version"
ln -sfn "versions/$version" "$install_dir/current"

if [ -z "${OPS_CONSOLE_NO_LINK:-}" ]; then
  mkdir -p "$bin_dir"
  ln -sfn "$install_dir/current/bin/ops-console" "$bin_dir/ops-console"
fi

# Compiled code is keyed by file content; entries for versions that are gone would only pile up.
rm -rf "$install_dir/compile-cache"

# Reinstalling the current version leaves the previous one in place.
if [ "$previous" != "$version" ]; then
  for dir in "$install_dir"/versions/*; do
    name=$(basename "$dir")
    if [ "$name" != "$version" ] && [ "$name" != "$previous" ]; then
      rm -rf "$dir"
    fi
  done
fi

# Puts ~/.local/bin on the PATH of new terminals: the line and the mark the desktop app's Add to PATH writes, once.
# Fails for a shell whose profile it does not know, and for a profile it cannot write.
add_to_path() {
  shell=${SHELL:-$( [ "$platform" = darwin ] && echo zsh || echo bash )}
  line='export PATH="$PATH:$HOME/.local/bin"'
  case "${shell##*/}/$platform" in
    zsh/*) profile=${ZDOTDIR:-$HOME}/.zshrc ;;
    bash/linux) profile=$HOME/.bashrc ;;
    fish/*) profile=$HOME/.config/fish/config.fish line='fish_add_path --append --path $HOME/.local/bin' ;;
    *) return 1 ;;
  esac
  grep -qF "$line" "$profile" && return 0
  mkdir -p "${profile%/*}" && printf '\n# Added by Ops Console\n%s\n' "$line" >>"$profile" || return 1
  echo "Added $bin_dir to your PATH in $profile"
}

echo "Installed ops-console $version"
# The command as this terminal finds it: a new PATH reaches only the terminals opened after it.
run=ops-console
if [ -z "${OPS_CONSOLE_NO_LINK:-}" ]; then
  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *)
      run='~/.local/bin/ops-console'
      # Only with somebody at the terminal to read which file changed.
      if [ -t 1 ] && add_to_path 2>/dev/null; then
        echo "Open a new terminal to use ops-console by its name."
      else
        echo "$bin_dir is not on your PATH. Add this line to your shell profile:"
        echo "  export PATH=\"\$HOME/.local/bin:\$PATH\""
      fi
      ;;
  esac
fi

# Administrator access is on unless the operator turned it off (ADR 0015). OPS_CONSOLE_NO_ADMIN turns it off, and it
# stays off across updates. Otherwise the first install asks for the sudo password on the terminal, even when this
# script itself arrives on stdin through `curl | sh`, by starting the console; with no terminal it waits for the first
# `ops-console start` in one. A preference already off is left off: only `admin on` turns it back on.
cli=$install_dir/current/bin/ops-console
if [ -n "${OPS_CONSOLE_NO_ADMIN:-}" ]; then
  if "$cli" admin off >/dev/null 2>&1; then
    echo "Administrator access is off, as OPS_CONSOLE_NO_ADMIN asked. Turn it on with: $run admin on"
  else
    echo "Administrator access could not be turned off; run: $run admin off"
  fi
fi

# A terminal at this machine: not a script, not an SSH session, and on Linux a desktop to show windows on.
at_desk=
if (exec </dev/tty) 2>/dev/null && [ -z "${SSH_CONNECTION:-}${SSH_CLIENT:-}${SSH_TTY:-}" ]; then
  if [ "$platform" = darwin ] || [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then at_desk=1; fi
fi

# The desktop app: a window of its own onto this console, from the same release. Asked once, on a first install at the
# desk; OPS_CONSOLE_DESKTOP=1 installs it anyway, and OPS_CONSOLE_NO_DESKTOP never asks.
install_desktop() {
  if [ "$platform" = darwin ]; then
    file=ops-console-desktop-mac-$arch.dmg
  else
    # electron-builder names an x64 AppImage x86_64.
    file=ops-console-desktop-linux-$( [ "$arch" = x64 ] && echo x86_64 || echo arm64 ).AppImage
  fi
  if ! fetch_release_file "$file"; then
    echo "The desktop app could not be downloaded; get it from https://github.com/$repo/releases"
    return 0
  fi
  expected=$(awk -v file="$file" '$2 == file { print $1 }' "$work/checksums.txt")
  if [ -z "$expected" ] || [ "$expected" != "$(sha256 "$work/$file")" ]; then
    echo "The desktop app did not match its checksum and was not installed."
    return 0
  fi
  mkdir -p "$HOME/Applications"
  if [ "$platform" = darwin ]; then
    mount="$work/desktop-volume"
    mkdir "$mount"
    hdiutil attach -nobrowse -quiet -mountpoint "$mount" "$work/$file"
    rm -rf "$HOME/Applications/Ops Console.app"
    cp -R "$mount/Ops Console.app" "$HOME/Applications/"
    hdiutil detach -quiet "$mount" || true
    echo "Installed the desktop app in ~/Applications/Ops Console.app"
  else
    app="$HOME/Applications/Ops-Console.AppImage"
    mv "$work/$file" "$app"
    chmod +x "$app"
    entries="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
    mkdir -p "$entries"
    cat >"$entries/ops-console-desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Ops Console
Exec="$app" %U
Terminal=false
Categories=Development;
MimeType=x-scheme-handler/ops-console;
EOF
    command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$entries" >/dev/null 2>&1 || true
    command -v xdg-mime >/dev/null 2>&1 && xdg-mime default ops-console-desktop.desktop x-scheme-handler/ops-console || true
    echo "Installed the desktop app in ~/Applications/Ops-Console.AppImage"
  fi
}

if [ -z "$previous" ] && [ -z "${OPS_CONSOLE_NO_DESKTOP:-}" ]; then
  if [ -n "${OPS_CONSOLE_DESKTOP:-}" ]; then
    install_desktop
  elif [ -n "$at_desk" ]; then
    printf 'Install the Ops Console desktop app too? [y/N] '
    read -r answer </dev/tty || answer=
    case $answer in [yY]*) install_desktop ;; esac
  fi
fi

if [ -z "${OPS_CONSOLE_NO_ADMIN:-}" ] && [ -z "$previous" ]; then
  if (exec </dev/tty) 2>/dev/null; then
    # start asks only while Administrator access waits for the password, never when it was turned off.
    if "$cli" start </dev/tty; then
      # Opens it once, in the desktop app when it was just installed, else the browser; never over SSH or headless.
      if [ -n "$at_desk" ] && [ -z "${OPS_CONSOLE_NO_OPEN:-}" ]; then
        "$cli" open || true
      fi
    else
      echo "ops-console did not start; run: $run start"
    fi
  else
    echo "Administrator access waits for your sudo password, unless you turned it off: the first $run start in a terminal asks for it."
  fi
fi
echo "Run: $run start && $run open"
