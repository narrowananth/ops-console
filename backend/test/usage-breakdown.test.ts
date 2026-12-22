import { UsagePriceSource, UsageRange } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { accountUsageOf, hoursOf } from '../src/agent/account-usage';
import type { UsageLine } from '../src/agent/pricing';
import type { UsageRow } from '../src/agent/run-steps';
import { rollupOf } from '../src/agent/usage-history';
import { resolvePrice, rowCost } from '../src/agent/usage-prices';

const now = new Date(2026, 10, 6, 15, 30, 0);
const at = (day: number, hour = 10) => new Date(2026, 10, day, hour, 0, 0).toISOString();
const accounts = [{ id: 'a1', label: 'ops@example.com', email: 'ops@example.com', enabled: true, position: 1 }];

const line = (model: string, extra: Partial<UsageLine> = {}): UsageLine => ({
  agent_id: null,
  model,
  input: 1_000_000,
  output: 100_000,
  cache_read: 2_000_000,
  cache_write: 0,
  ...extra,
});

const run = (id: string, lines: UsageLine[] | null, day = 6, hour = 10): UsageRow => ({
  sessionId: id,
  accountId: 'a1',
  purpose: null,
  runStartedAt: at(day, hour - 1),
  finishedAt: at(day, hour),
  costUsd: 4,
  tokens: 500,
  lines,
});

const history = (rows: UsageRow[]) => {
  const rollups = rows.map((usage) => rollupOf({ usage, agents: [], kind: 'repo', outcome: 'done' }));
  return { usage: rollups.flatMap((one) => one.usage), runs: rollups.map((one) => one.run) };
};

describe('Usage › Prices', () => {
  it('prices a model from the list, the operator, an alias, or as the dearest when unknown', () => {
    expect(resolvePrice('claude-sonnet-5-5', { prices: [], aliases: [] })).toMatchObject({
      source: UsagePriceSource.List,
      pricedAs: null,
    });
    expect(resolvePrice('gpt-5.5-codex', { prices: [], aliases: [] }).source).toBe(UsagePriceSource.Unpriced);
    expect(resolvePrice('acme-coder', { prices: [], aliases: [] }).source).toBe(UsagePriceSource.Estimate);
    const book = {
      prices: [{ model: 'acme-', input: 1, output: 2, cache_read: 0.1, cache_write: 1 }],
      aliases: [{ alias: 'gateway/sonnet', model: 'claude-sonnet-5-5' }],
    };
    expect(resolvePrice('acme-coder', book)).toMatchObject({ source: UsagePriceSource.Custom, pricedAs: null });
    expect(resolvePrice('gateway/sonnet-latest', book)).toMatchObject({
      source: UsagePriceSource.List,
      pricedAs: 'claude-sonnet-5-5',
      price: { input: 3, output: 15 },
    });
  });

  it('keeps a list-priced row at the cost it was written with, and costs a covered row again', () => {
    const tokens = { input: 1_000_000, output: 0, cache_read: 0, cache_write: 0 };
    expect(rowCost({ model: 'claude-sonnet-5-5', tokens, costUsd: 2.5 }, { prices: [], aliases: [] })).toMatchObject({
      cost: 2.5,
      byType: { input: 2.5 },
    });
    const custom = {
      prices: [{ model: 'claude-sonnet', input: 10, output: 0, cache_read: 0, cache_write: 0 }],
      aliases: [],
    };
    expect(rowCost({ model: 'claude-sonnet-5-5', tokens, costUsd: 2.5 }, custom).cost).toBe(10);
  });
});

describe('the breakdown of a range', () => {
  it('splits cost by model and kind of token, counts cache savings and unpriced tokens', () => {
    const report = accountUsageOf({
      history: history([run('s1', [line('claude-sonnet-5-5'), line('gpt-5.5-codex')]), run('s2', null)]),
      accounts,
      query: { range: UsageRange.Week },
      now,
    });
    const sonnet = report.models.find((one) => one.model === 'claude-sonnet-5-5');
    // 1M input at $3, 0.1M output at $15, 2M cache reads at $0.30.
    expect(sonnet?.cost_usd).toBeCloseTo(3 + 1.5 + 0.6, 6);
    expect(sonnet?.cost_by_type).toMatchObject({ input: 3, output: 1.5 });
    expect(sonnet?.cache_savings_usd).toBeCloseTo(2 * (3 - 0.3), 6);
    expect(report.models.find((one) => one.model === 'gpt-5.5-codex')?.price).toBe(UsagePriceSource.Unpriced);
    expect(report.unpriced_tokens).toBe(3_100_000);
    // The run kept only as a total: its cost goes under other, its model is ''.
    expect(report.cost_by_type.other).toBe(4);
    expect(report.models.map((one) => one.model)).toContain('');
    const today = report.days.find((day) => day.date === '2026-11-06');
    expect(today?.by_model.map((one) => one.model).sort()).toEqual(['', 'claude-sonnet-5-5', 'gpt-5.5-codex']);
    expect(report.hours).toBeNull();
  });

  it('costs a model again at the operator price, in the totals and the days', () => {
    const report = accountUsageOf({
      history: history([run('s1', [line('claude-sonnet-5-5', { output: 0, cache_read: 0 })])]),
      accounts,
      query: { range: UsageRange.Week },
      now,
      book: { prices: [{ model: 'claude-sonnet', input: 1, output: 1, cache_read: 1, cache_write: 1 }], aliases: [] },
    });
    expect(report.totals.cost_usd).toBeCloseTo(1, 6);
    expect(report.days.at(-1)?.cost_usd).toBeCloseTo(1, 6);
    expect(report.models[0]?.price).toBe(UsagePriceSource.Custom);
  });

  it('Today lists each hour so far with the runs that ended in it', () => {
    const hours = hoursOf({
      runs: [
        { finishedAt: at(6, 9), accountId: 'a1', costUsd: 2, tokens: 10, lines: null },
        { finishedAt: at(6, 9), accountId: '', costUsd: 1, tokens: 5, lines: null },
        { finishedAt: at(5, 9), accountId: 'a1', costUsd: 7, tokens: 5, lines: null },
      ],
      day: '2026-11-06',
      now,
      only: undefined,
      book: { prices: [], aliases: [] },
    });
    expect(hours).toHaveLength(16);
    expect(hours[9]).toMatchObject({ cost_usd: 3, tokens: 15, runs: 2 });
    expect(hours[9]?.by_account).toEqual([
      { account_id: 'a1', cost_usd: 2 },
      { account_id: null, cost_usd: 1 },
    ]);
    expect(hours[10]?.runs).toBe(0);
  });
});
