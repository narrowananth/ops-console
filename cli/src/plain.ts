const escaped = (char: string) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;

/**
 * Text from the daemon as a terminal may show it: a title or a reply can hold escape sequences the terminal would obey.
 * Each control character but a new line and a tab prints as `\u001b`.
 */
export const plain = (value: string) => value.replaceAll('\r\n', '\n').replace(/[^\P{Cc}\n\t]/gu, escaped);

/** The same on one line, for a title, a name or a branch. */
export const plainLine = (value: string) => plain(value).replace(/[\n\t]+/g, ' ');

/** `value` as JSON. `JSON.stringify` leaves DEL and the C1 controls raw, and a terminal obeys those too. */
export const plainJson = (value: unknown) => JSON.stringify(value, null, 2).replace(/[\u007f-\u009f]/g, escaped);
