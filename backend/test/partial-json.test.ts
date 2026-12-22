import { describe, expect, it } from 'vitest';
import { partialObject } from '../src/agent/partial-json';

describe('partialObject', () => {
  it('reads what a streaming input holds so far', () => {
    expect(partialObject('')).toBeNull();
    expect(partialObject('{"command":"pnpm te')).toEqual({ command: 'pnpm te' });
    expect(partialObject('{"file_path":"/repo/a.ts","off')).toEqual({ file_path: '/repo/a.ts' });
    expect(partialObject('{"file_path":"/repo/a.ts","offset":')).toEqual({ file_path: '/repo/a.ts' });
    expect(partialObject('{"url":"https://example.com/a\\')).toEqual({ url: 'https://example.com/a' });
    expect(partialObject('{"edits":[{"old_string":"a"},{"new')).toEqual({ edits: [{ old_string: 'a' }, {}] });
  });
});
