/**
 * An account's Launch arguments split as a POSIX shell splits them, without running one: single and double quotes, and a
 * backslash before a space or a quote. Nothing expands. As t3code's `tokenizeCliArgs`.
 */
export function tokenizeCliArgs(input: string | null | undefined): string[] {
  if (!input) return [];
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | undefined;
  let quoted = false;
  for (let index = 0; index < input.length; index++) {
    const char = input.charAt(index);
    if (quote) {
      if (char === quote) {
        quote = undefined;
        quoted = true;
      } else if (char === '\\' && quote === '"') {
        const next = input.charAt(index + 1);
        if (['"', '\\', '$', '`'].includes(next) && next !== '') {
          current += next;
          index++;
        } else current += char;
      } else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      quoted = true;
    } else if (/\s/.test(char)) {
      if (current || quoted) {
        tokens.push(current);
        current = '';
        quoted = false;
      }
    } else if (char === '\\') {
      const next = input.charAt(index + 1);
      if (next !== '' && /[\s'"]/.test(next)) {
        current += next;
        index++;
      } else current += char;
    } else current += char;
  }
  if (current || quoted) tokens.push(current);
  return tokens;
}

/**
 * Long flags as a map, `--name value`, `--name=value` or a bare `--name` (null); the last of a repeated flag wins. A
 * token after `--`, or one that is no flag, is positional. As t3code's `parseCliArgs`.
 */
export function parseCliArgs(args: string | readonly string[]): {
  flags: Record<string, string | null>;
  positionals: string[];
} {
  const tokens = typeof args === 'string' ? tokenizeCliArgs(args) : [...args];
  const flags: Record<string, string | null> = {};
  const positionals: string[] = [];
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at] ?? '';
    if (token === '--') {
      positionals.push(...tokens.slice(at + 1));
      break;
    }
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const rest = token.slice(2);
    const equals = rest.indexOf('=');
    if (equals !== -1) {
      flags[rest.slice(0, equals)] = rest.slice(equals + 1);
      continue;
    }
    const next = tokens[at + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[rest] = next;
      at++;
    } else flags[rest] = null;
  }
  return { flags, positionals };
}

/** Every value given to a repeatable flag, `--name value` or `--name=value`, in order. */
export function flagValues(args: string | readonly string[], name: string): string[] {
  const tokens = typeof args === 'string' ? tokenizeCliArgs(args) : [...args];
  const values: string[] = [];
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at] ?? '';
    if (token === '--') break;
    if (token.startsWith(`--${name}=`)) values.push(token.slice(name.length + 3));
    else if (token === `--${name}`) {
      const next = tokens[at + 1];
      if (next !== undefined && !next.startsWith('--')) {
        values.push(next);
        at++;
      }
    }
  }
  return values;
}
