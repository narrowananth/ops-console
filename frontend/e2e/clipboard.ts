/**
 * Text as the OS clipboard gives it back: Windows keeps text with CRLF line ends, so Chrome there reads back `\r\n`
 * for each `\n` the page wrote. The page wrote the same text on every OS.
 */
export const asClipboardText = (text: string): string =>
  process.platform === 'win32' ? text.replace(/\r?\n/g, '\r\n') : text;
