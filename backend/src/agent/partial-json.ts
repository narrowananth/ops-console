/**
 * The object a tool call's input holds so far, from the start of its JSON as it streams: an unfinished string is
 * closed where it stops, an unfinished key or literal is dropped. Null until the text holds an object.
 */
export function partialObject(text: string): Record<string, unknown> | null {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  // The last place a value ended or a container opened, outside a string: cutting there always leaves valid JSON.
  let cut: { at: number; stack: string[] } | null = null;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{' || char === '[') {
      stack.push(char === '{' ? '}' : ']');
      cut = { at: index + 1, stack: [...stack] };
    } else if (char === '}' || char === ']') {
      stack.pop();
      cut = { at: index + 1, stack: [...stack] };
    } else if (char === ',') cut = { at: index, stack: [...stack] };
  }
  if (stack.length === 0 && cut === null) return null;
  const close = (body: string, open: string[]) => `${body}${[...open].reverse().join('')}`;
  const whole = inString ? `${escaped ? text.slice(0, -1) : text}"` : text.replace(/[\s,]+$/, '');
  const tries = [close(whole, stack)];
  if (cut) tries.push(close(text.slice(0, cut.at), cut.stack));
  for (const attempt of tries) {
    try {
      const value: unknown = JSON.parse(attempt);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      // An unfinished key or literal; the next try cuts it off.
    }
  }
  return null;
}
