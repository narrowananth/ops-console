import { describe, expect, it } from 'vitest';
import { readingOf } from '../src/accounts/usage-source';

describe('a usage read from Anthropic', () => {
  it('reads a window that has not started (no use since it reset) as 0% with no reset time', () => {
    expect(
      readingOf({
        five_hour: { utilization: null, resets_at: null },
        seven_day: { utilization: 40, resets_at: '2026-11-04T10:00:00.000Z' },
      }),
    ).toEqual({
      fiveHour: { pct: 0, resetsAt: null },
      weekly: { pct: 40, resetsAt: '2026-11-04T10:00:00.000Z' },
    });
    expect(readingOf({ five_hour: null })).toEqual({
      fiveHour: { pct: 0, resetsAt: null },
      weekly: { pct: 0, resetsAt: null },
    });
  });
});
