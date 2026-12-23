/** Where the next character that is not whitespace or a comment sits, from `at`. */
function nextSignificant(source: string, from: number): number {
  let at = from;
  while (at < source.length) {
    const char = source[at] ?? '';
    if (/\s/.test(char)) at += 1;
    else if (char === '/' && source[at + 1] === '/') {
      while (at < source.length && source[at] !== '\n') at += 1;
    } else if (char === '/' && source[at + 1] === '*') {
      const end = source.indexOf('*/', at + 2);
      at = end === -1 ? source.length : end + 2;
    } else return at;
  }
  return at;
}

/**
 * JSON with comments and trailing commas, as VS Code writes its theme files; undefined when it does not parse. A `//`
 * or a comma inside a string stays.
 */
export function parseJsonc(source: string): unknown {
  let out = '';
  let at = 0;
  while (at < source.length) {
    const char = source[at] ?? '';
    const next = source[at + 1];
    if (char === '"') {
      let end = at + 1;
      while (end < source.length && source[end] !== '"') end += source[end] === '\\' ? 2 : 1;
      out += source.slice(at, end + 1);
      at = end + 1;
    } else if (char === '/' && next === '/') {
      while (at < source.length && source[at] !== '\n') at += 1;
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', at + 2);
      if (end === -1) return undefined;
      at = end + 2;
    } else if (char === ',') {
      const closer = source[nextSignificant(source, at + 1)];
      if (closer !== '}' && closer !== ']') out += char;
      at += 1;
    } else {
      out += char;
      at += 1;
    }
  }
  try {
    return JSON.parse(out);
  } catch {
    return undefined;
  }
}
