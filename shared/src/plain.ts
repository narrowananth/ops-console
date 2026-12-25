const escaped = (char: string) => {
  const code = (char.codePointAt(0) ?? 0).toString(16);
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, '0')}`;
};

/**
 * Text as a terminal may show it: a title, a reply or an error can hold escape sequences the terminal would obey. Each
 * control character but a new line and a tab prints as its code (`\u001b`).
 */
export const plain = (value: string) => value.replaceAll('\r\n', '\n').replace(/[^\P{Cc}\n\t]/gu, escaped);

/** The same on one line, for a title, a name or a branch. */
export const plainLine = (value: string) => plain(value).replace(/[\n\t]+/g, ' ');

/** `value` as JSON. `JSON.stringify` leaves DEL and the C1 controls raw, and a terminal obeys those too. */
export const plainJson = (value: unknown) => JSON.stringify(value, null, 2).replace(/[\u007f-\u009f]/g, escaped);

/** An emoji, whose own invisible characters stay, or one that is invisible or reorders the text around it. */
const HIDING =
  /\p{Extended_Pictographic}(?:\ufe0f?\u200d\p{Extended_Pictographic})*\ufe0f?|[^\P{Cc}\n\t]|[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu;
/** Blank lines on end, and blanks on one line, that a note replaces. */
const MAX_BLANK_LINES = 3;
const LONG_GAP = /(?:[^\S\n]|\u2800){80,}/g;

/**
 * Text the operator agrees to, such as a command, with nothing in it out of sight: a character that is invisible or
 * reorders the text prints as its code, and a long blank stretch, which would push the rest off the card, as a note.
 */
export const plainToApprove = (value: string) =>
  value
    .replaceAll('\r\n', '\n')
    .replace(HIDING, (part) => (/^\p{Extended_Pictographic}/u.test(part) ? part : escaped(part)))
    .replace(/\n[\s\u2800]*\n/g, (run) => {
      const lines = run.split('\n').length - 2;
      return lines > MAX_BLANK_LINES ? `\n[${lines} blank lines]\n` : run;
    })
    .replace(LONG_GAP, (run) => `[${run.length} spaces]`);
