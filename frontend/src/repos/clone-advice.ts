/**
 * What to do about a clone git refused, from git's own last line: the cause is one of a few, and the line alone ("Permission
 * denied (publickey).") does not say which login to fix. Null when git's line says enough, or nothing is known.
 */
export function cloneAdvice(message: string): string | null {
  if (
    /could not read username|terminal prompts disabled|authentication failed|invalid username or password/i.test(
      message,
    )
  ) {
    return 'That repository is private and git has no saved login for it. Set up a git credential helper (the Keychain on macOS, Git Credential Manager on Windows, libsecret on Linux) and clone once from a terminal, or use the SSH address.';
  }
  if (/publickey|host key verification failed|could not read from remote repository/i.test(message)) {
    return 'This machine’s SSH key is not allowed on that repository, or ssh has no key loaded. Try ssh -T git@host in a terminal, or use the HTTPS address if a credential helper is set up.';
  }
  if (/could not create (work tree )?dir|leading directories|no such file or directory/i.test(message)) {
    return 'The clone folder is not reachable, for example a drive that is not plugged in. Plug it in, or choose another folder: the new one is saved in its place.';
  }
  if (/repository not found|does not exist|not found/i.test(message)) {
    return 'Check the address, and that your account can see the repository.';
  }
  return null;
}
