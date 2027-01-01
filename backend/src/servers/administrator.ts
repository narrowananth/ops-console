/** One word for `sh`, whatever it holds. */
export const shellWord = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Puts a `sudo` first on the PATH that answers its own password prompt, from a folder only this user may read, gone
 * when the command ends. The password is never in the arguments of a program, which everyone on the machine may see:
 * `printf` is the shell's own. A folder whose programs may not run, as on a `noexec` mount, is passed over.
 */
const SCRIPT = String.raw`askpass_folder() {
  umask 077
  for base in /dev/shm "$TMPDIR" /tmp; do
    folder=$(mktemp -d "$base/ops-XXXXXXXX" 2>/dev/null) || continue
    printf '%s\n' "$password" > "$folder/askpass.password"
    printf '#!/bin/sh\ncat "%s/askpass.password"\n' "$folder" > "$folder/askpass"
    printf '#!/bin/sh\nwhile :; do case "$1" in -n | -S | --non-interactive | --stdin) shift ;; *) break ;; esac; done\nexec "%s" -A "$@"\n' "$1" > "$folder/sudo"
    chmod 700 "$folder/askpass" "$folder/sudo"
    if "$folder/askpass" >/dev/null 2>&1; then echo "$folder"; return; fi
    rm -rf "$folder"
  done
}
main() {
  if [ -n "$password" ] && [ "$(id -u)" != 0 ] && sudo=$(command -v sudo); then
    folder=$(askpass_folder "$sudo")
    if [ -n "$folder" ]; then
      trap 'rm -rf "$folder"' EXIT
      trap 'exit 129' HUP INT TERM
      PATH="$folder:$PATH"; SUDO_ASKPASS="$folder/askpass"; export PATH SUDO_ASKPASS
    fi
  fi
  "$shell" -c "$command"
}
main </dev/null
`;

/**
 * For `sh -s`: runs `command` in the login shell of the Server's user, where every `sudo` takes `password`. It ends
 * with the command's own exit code.
 */
export const withSudo = (command: string, password: string | null, shell = '"${SHELL:-sh}"'): string =>
  `password=${shellWord(password ?? '')}\ncommand=${shellWord(command)}\nshell=${shell}\n${SCRIPT}`;

/**
 * For `sh -s`: runs a script of ours as root. `sudo` itself says why when it will not. The script's first argument is
 * the file that holds the password while it runs; where there is none, no such file is there.
 */
export const asRoot = (script: string, password: string | null): string =>
  withSudo(
    `script=${shellWord(script)}\nif [ "$(id -u)" = 0 ]; then exec sh -c "$script" ops-console; else exec sudo -n sh -c "$script" ops-console "\${SUDO_ASKPASS:+$SUDO_ASKPASS.password}"; fi`,
    password,
    'sh',
  );
