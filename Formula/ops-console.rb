class OpsConsole < Formula
  desc "Local web console for production ops on top of Claude Code"
  homepage "https://opsconsole.org"
  license "MIT"

  on_macos do
    on_arm do
      url "https://github.com/narrowananth/ops-console/releases/download/v3.0.1/ops-console-darwin-arm64.tar.gz",
          using: :nounzip
      sha256 "c5197d7ce1645a895ee4050b9ec2d15727ea41e1e51ed81ac24374c6a3937b1f"
    end

    on_intel do
      url "https://github.com/narrowananth/ops-console/releases/download/v3.0.1/ops-console-darwin-x64.tar.gz",
          using: :nounzip
      sha256 "58b94fd2f8eed556b80f31071f38173fee4ba06eb8f2feadd2f6cc30e8ab6cdd"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/narrowananth/ops-console/releases/download/v3.0.1/ops-console-linux-arm64.tar.gz",
          using: :nounzip
      sha256 "ce1218fac334e60c875ba8902610e2ed1fb116348ecb0eb63dbb2ac5b7c6aec1"
    end

    on_intel do
      url "https://github.com/narrowananth/ops-console/releases/download/v3.0.1/ops-console-linux-x64.tar.gz",
          using: :nounzip
      sha256 "702fff90ec23bdadb8944b2a197469a421bf2f4030a07633c99334777f7c286d"
    end
  end

  def install
    tarball = Dir["ops-console-*.tar.gz"].first
    release = libexec/"release"
    release.install tarball
    # install.sh reads the release folder: the tarball, its checksum line and the script itself.
    system "tar", "-xzf", release/tarball, "-C", release, "./install.sh"
    checksum = Digest::SHA256.file(release/tarball).hexdigest
    (release/"checksums.txt").write "#{checksum}  #{tarball}\n"
    (libexec/"VERSION").write "#{version}\n"
    (bin/"ops-console").write <<~'ENTRY'
      #!/bin/sh
      # The ops-console command Homebrew installs, on macOS and on Linux. It installs the formula's version of the app into
      # ~/.ops-console, then runs the installed command.
      set -eu
      self=$0
      while [ -L "$self" ]; do
        target=$(readlink "$self")
        case $target in
          /*) self=$target ;;
          *) self=$(dirname "$self")/$target ;;
        esac
      done
      prefix=$(cd "$(dirname "$self")/.." && pwd -P)
      release=$prefix/libexec/release
      formula_version=$(cat "$prefix/libexec/VERSION")
      installed_cli=$HOME/.ops-console/current/bin/ops-console

      say() { echo "ops-console: $*" >&2; }

      newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]; }

      installed=$(cat "$HOME/.ops-console/current/VERSION" 2>/dev/null || true)
      command=${1:-}
      if [ -z "$installed" ] && [ "$command" = uninstall ]; then
        say "ops-console is not installed; nothing to remove"
        exit 0
      fi

      # update and uninstall act on the installed app as it is, so an older app is not first upgraded to the formula's.
      check=1
      if [ -n "$installed" ]; then
        case $command in update | uninstall) check= ;; esac
      fi

      if [ -n "$check" ] && { [ -z "$installed" ] || newer "$formula_version" "$installed"; }; then
        # The install script picks the arm64 build in a Rosetta shell, but an Intel Homebrew on an Apple silicon Mac holds
        # the x64 tarball. Only a Mac's formula holds a darwin tarball, so Linux never reaches this.
        if ls "$release"/ops-console-darwin-x64.tar.gz >/dev/null 2>&1 && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then
          say "this Homebrew is the Intel one; install the native Homebrew in /opt/homebrew and run brew install again"
          exit 1
        fi
        running=
        if [ -n "$installed" ] && "$installed_cli" status >/dev/null 2>&1; then running=1; fi
        say "installing $formula_version"
        # The release folder holds no Desktop app (the cask installs it), and the command typed says whether to open.
        OPS_CONSOLE_RELEASE_URL=file://$release OPS_CONSOLE_NO_LINK=1 OPS_CONSOLE_NO_DESKTOP=1 OPS_CONSOLE_NO_OPEN=1 \
          sh "$release/install.sh" || exit $?
        if [ -n "$running" ]; then
          # The new version's CLI: the CLI has no restart, and start on a running daemon only reports it.
          "$installed_cli" stop >&2
          "$installed_cli" start >&2
        fi
      fi

      export OPS_CONSOLE_NO_LINK=1
      exec "$installed_cli" "$@"
    ENTRY
    chmod 0755, bin/"ops-console"
  end

  def caveats
    <<~EOS
      Start the console:
        ops-console start && ops-console open

      The first ops-console command installs the app into ~/.ops-console. To remove the app,
      run `ops-console uninstall` before `brew uninstall ops-console`. Your data and logs stay.

      The desktop app, a window of its own onto the console:
        brew install --cask narrowananth/ops-console/ops-console-desktop
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/ops-console --version")
  end
end
