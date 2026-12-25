import os from 'node:os';
import { FEEDBACK_TEXT_MAX } from '@ops-console/shared';
import { REDACTED, redact } from '../action-log/redact';
import { maskSecrets } from '../secrets/secret-values';

const EMAIL = /[A-Za-z0-9.!#$%&'*+=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** A URL that names a user before the host, with or without a password. */
const URL_USER = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
/** An absolute path: `/a/b`, `~/a`, `C:\a`. A one-segment `/compact` and the path part of a URL are not one. */
const PATH = /(?<![\w.:/~-])(?:~[\\/]|\/(?=[^\s/]+\/)|[A-Za-z]:[\\/])[^\s"'`<>()]*/g;
/** A long run of letters and digits with many digits: a key, a hash or an id. */
const RANDOM_RUN = /\b(?=[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g;

/**
 * A report's text as it is kept: secrets, email addresses, user names in URLs, file paths and long random runs replaced
 * with `[redacted]`, any `known` value (the home folder, the user name) too, then cut to {@link FEEDBACK_TEXT_MAX}.
 */
export function scrubFeedbackText(text: string, known: string[] = defaultKnown()): string {
  let result = redact(maskSecrets(text))
    .replace(URL_USER, `$1${REDACTED}@`)
    .replace(EMAIL, REDACTED)
    .replace(PATH, REDACTED)
    .replace(RANDOM_RUN, REDACTED);
  for (const value of known.filter((one) => one.length >= 3).sort((a, b) => b.length - a.length)) {
    result = result.split(value).join(REDACTED);
  }
  result = result.replace(/\s+/g, ' ').trim();
  return result.length <= FEEDBACK_TEXT_MAX ? result : `${result.slice(0, FEEDBACK_TEXT_MAX - 1)}…`;
}

/** What this machine calls the operator: their home folder and user name. */
function defaultKnown(): string[] {
  const home = os.homedir();
  let user = '';
  try {
    user = os.userInfo().username;
  } catch {
    // No user record, as in some containers: the home folder still goes.
  }
  return [home, user];
}
