// Announces a published release to the chat channel the repository's RELEASE_WEBHOOK_URL secret names (a Discord or
// Slack incoming webhook):
//   RELEASE_WEBHOOK_URL=… node scripts/announce-release.mjs <version> <release-url> [<notes.md>]
// Without the secret it says so and does nothing. A failed post fails the step; the release stays as it is.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Discord refuses a message over 2000 characters. */
export const LIMIT = 2000;

/** The message: what came out and where, then as much of the notes as fits. */
export function announcement({ version, url, notes = '' }) {
  const nightly = version.includes('-nightly.');
  const head = `${nightly ? 'Ops Console Nightly' : 'Ops Console'} ${version} is out: ${url}`;
  const body = notes
    .replace(/^## .*\n+/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (body === '') return head;
  const room = LIMIT - head.length - 2;
  const cut = body.length <= room ? body : `${body.slice(0, room - 2).replace(/\s+\S*$/, '')} …`;
  return `${head}\n\n${cut}`;
}

/** The webhook body: Discord reads `content`, Slack `text`; each ignores the other's. */
export const payload = (message) => ({ content: message, text: message });

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [version, url, notesFile] = process.argv.slice(2);
  const hook = process.env.RELEASE_WEBHOOK_URL?.trim();
  if (!version || !url) {
    console.error('usage: node scripts/announce-release.mjs <version> <release-url> [<notes.md>]');
    process.exit(2);
  }
  if (!hook) {
    console.log('No RELEASE_WEBHOOK_URL secret: the release is not announced.');
    process.exit(0);
  }
  const notes = notesFile ? readFileSync(notesFile, 'utf8') : '';
  const response = await fetch(hook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload(announcement({ version, url, notes }))),
  });
  if (!response.ok) {
    console.error(`The webhook answered ${response.status}.`);
    process.exit(1);
  }
  console.log(`Announced ${version}.`);
}
