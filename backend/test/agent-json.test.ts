import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseAgentJson } from '../src/common/agent-json';
import { cpuTime } from './helpers';

const schema = z.object({ title: z.string() });

describe('parseAgentJson', () => {
  it('reads the last block, one that holds a block of its own, and bare braces', () => {
    const block = (title: string) => `\`\`\`json\n${JSON.stringify({ title })}\n\`\`\``;
    expect(parseAgentJson(`${block('first')} then ${block('last')}`, schema)).toEqual({ title: 'last' });
    expect(parseAgentJson(block('a ```json\n{}\n``` b'), schema)).toEqual({ title: 'a ```json\n{}\n``` b' });
    expect(parseAgentJson('Done: {"title":"bare"}.', schema)).toEqual({ title: 'bare' });
    expect(parseAgentJson('no JSON', schema)).toBeNull();
  });

  it('reads a block that is never closed in a moment', async () => {
    let read: unknown;
    expect(
      await cpuTime(() => {
        read = parseAgentJson(`\`\`\`json${' '.repeat(200_000)}`, schema);
      }),
    ).toBeLessThan(1000);
    expect(read).toBeNull();
  });
});
