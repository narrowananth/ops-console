import { type AccountUsageReport, type UsageModelAlias, type UsagePrice, UsagePriceSource } from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { money, tokens } from '../agent-runs/run-look';
import { Button } from '../components/ui/button';
import { DayBars, type DayPaint } from '../components/ui/day-bars';
import { CloseIcon } from '../components/ui/icons';
import { useSaveUsagePrices, useUsagePrices } from '../lib/usage-price-queries';

type ModelRow = AccountUsageReport['models'][number];
type Kind = 'input' | 'output' | 'cache_read' | 'cache_write' | 'other';

const KINDS: { key: Kind; label: string; paint: string }[] = [
  { key: 'input', label: 'Input', paint: 'bg-info' },
  { key: 'output', label: 'Output', paint: 'bg-accent' },
  { key: 'cache_read', label: 'Cache read', paint: 'bg-ok' },
  { key: 'cache_write', label: 'Cache write', paint: 'bg-warn' },
  { key: 'other', label: 'Not split by kind', paint: 'bg-neutral-500' },
];

const card = 'rounded-xl border border-line bg-card shadow-sm';
const th = 'px-3 py-2 text-right text-[10px] font-bold tracking-wide text-neutral-700 uppercase first:text-left';
const td = 'px-3 py-2 text-right font-mono text-xs first:text-left first:font-sans first:text-[12.5px]';
const field =
  'w-full min-w-0 rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400';

/** A model's name on the page: tokens a run did not split by model have none. */
export const modelLabel = (model: string) => (model === '' ? 'Not split by model' : model);

const SOURCE_TEXT: Record<UsagePriceSource, { label: string; tip: string }> = {
  [UsagePriceSource.List]: { label: 'list price', tip: "The console's API list price for this model's family." },
  [UsagePriceSource.Custom]: { label: 'your price', tip: 'A price you set in Prices.' },
  [UsagePriceSource.Estimate]: {
    label: 'estimate',
    tip: 'No known family: priced like the dearest model, so the figure is never too low. Set its price in Prices.',
  },
  [UsagePriceSource.Unpriced]: {
    label: 'not priced',
    tip: 'A plan or your own API key pays for these tokens: they are counted, not costed.',
  },
};

function PriceChip({ row }: { row: ModelRow }) {
  if (row.model === '') return null;
  const text = SOURCE_TEXT[row.price];
  return (
    <span
      title={row.priced_as ? `Priced as ${row.priced_as}, by a Model alias. ${text.tip}` : text.tip}
      className={`rounded-full px-2 py-px text-[10px] font-semibold ${
        row.price === UsagePriceSource.Estimate
          ? 'bg-warn/15 text-warn'
          : row.price === UsagePriceSource.Custom
            ? 'bg-info/12 text-info'
            : 'bg-neutral-200 text-neutral-700'
      }`}
    >
      {row.priced_as ? `as ${row.priced_as}` : text.label}
    </span>
  );
}

/** A bar of shares, one coloured part per kind, with a legend of each kind's cost and share. */
function ShareBar({
  label,
  parts,
}: {
  label: string;
  parts: { key: string; label: string; value: number; paint: string }[];
}) {
  const sum = parts.reduce((all, part) => all + part.value, 0);
  const shown = parts.filter((part) => part.value > 0);
  const pct = (value: number) => (sum === 0 ? 0 : (value / sum) * 100);
  return (
    <div>
      <div className="flex h-3 gap-px overflow-hidden rounded-full bg-neutral-200" role="img" aria-label={label}>
        {shown.map((part) => (
          <i
            key={part.key}
            title={`${part.label}: ${pct(part.value).toFixed(0)}%`}
            className={`block ${part.paint}`}
            style={{ width: `${pct(part.value)}%` }}
          />
        ))}
      </div>
      <ul aria-label={`${label} legend`} className="m-0 mt-2 flex list-none flex-wrap gap-2 p-0 text-xs">
        {shown.map((part) => (
          <li key={part.key} className="flex items-center gap-1.5 rounded-full bg-bg px-2.5 py-1 text-neutral-800">
            <i aria-hidden className={`inline-block size-2 rounded-full ${part.paint}`} />
            {part.label}
            <span className="font-mono text-neutral-700">
              {money(part.value)} · {pct(part.value).toFixed(0)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Cost by kind of token, what the cache saved, and the tokens no price covers. */
export function TypeBreakdown({ report }: { report: AccountUsageReport }) {
  const { cost_by_type: costs } = report;
  const unpricedShare = report.totals.total_tokens === 0 ? 0 : report.unpriced_tokens / report.totals.total_tokens;
  return (
    <div className={`${card} flex flex-col gap-3 px-4 py-3`}>
      <ShareBar
        label="Cost by kind of token"
        parts={KINDS.map((kind) => ({ key: kind.key, label: kind.label, value: costs[kind.key], paint: kind.paint }))}
      />
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-neutral-700">
        <span>
          Cache savings <strong className="font-mono text-text">{money(report.cache_savings_usd)}</strong>: what the
          cache reads would have cost at the input price.
        </span>
        {report.unpriced_tokens > 0 && (
          <span>
            <strong className="font-mono text-text">{tokens(report.unpriced_tokens)}</strong> tokens (
            {Math.round(unpricedShare * 100)}%) are not priced: a plan or your own key pays them.
          </span>
        )}
      </div>
    </div>
  );
}

/** Each model's tokens and cost, dearest first; a row opens the model's detail. */
export function ModelTable({ report, onOpen }: { report: AccountUsageReport; onOpen: (model: string) => void }) {
  const total = report.models.reduce((sum, one) => sum + one.cost_usd, 0);
  return (
    <div className={`${card} overflow-hidden`}>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-line">
            <th className={th}>Model</th>
            <th className={th}>Share</th>
            <th className={th}>Tokens</th>
            <th className={th}>Cache savings</th>
            <th className={th}>Cost</th>
          </tr>
        </thead>
        <tbody>
          {report.models.map((one) => (
            <tr key={one.model} className="border-t border-line first:border-t-0">
              <td className={td}>
                <span className="inline-flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpen(one.model)}
                    className="cursor-pointer border-0 bg-transparent p-0 font-mono text-[12px] text-accent-700 underline-offset-2 hover:underline"
                  >
                    {modelLabel(one.model)}
                  </button>
                  <PriceChip row={one} />
                </span>
              </td>
              <td className={td}>{total === 0 ? '0%' : `${((one.cost_usd / total) * 100).toFixed(0)}%`}</td>
              <td className={td}>{tokens(one.total_tokens)}</td>
              <td className={td}>{one.model === '' ? '—' : money(one.cache_savings_usd)}</td>
              <td className={td}>{one.price === UsagePriceSource.Unpriced ? '—' : money(one.cost_usd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A modal with a title, a close button and a body; Escape and the dimmed page close it. */
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto max-h-[calc(100vh-48px)] w-[min(720px,calc(100vw-32px))] overflow-y-auto rounded-xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <header className="flex items-center gap-2 border-b border-line px-5 py-3">
        <h2 className="m-0 min-w-0 flex-1 truncate font-heading text-base">{title}</h2>
        <Button icon aria-label="Close" title="Close" className="size-7" onClick={onClose}>
          <CloseIcon />
        </Button>
      </header>
      <div className="flex flex-col gap-4 px-5 py-4">{children}</div>
    </dialog>
  );
}

/** One model: its tokens and cost by kind, its price and where it comes from, and its cost per day. */
export function ModelDialog({
  report,
  model,
  onClose,
  onEditPrice,
}: {
  report: AccountUsageReport;
  model: string;
  onClose: () => void;
  onEditPrice: () => void;
}) {
  const row = report.models.find((one) => one.model === model);
  return (
    <Modal title={modelLabel(model)} onClose={onClose}>
      {!row ? (
        <p className="m-0 text-xs text-neutral-700">No usage on this model in this range.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-700">
            <PriceChip row={row} />
            <span>
              {row.model === '' ? 'Runs that kept their tokens only as a total.' : SOURCE_TEXT[row.price].tip}
            </span>
          </div>
          <table className="w-full border-collapse rounded-lg border border-line">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>Kind</th>
                <th className={th}>Tokens</th>
                <th className={th}>Cost</th>
              </tr>
            </thead>
            <tbody>
              {KINDS.filter((kind) => kind.key !== 'other').map((kind) => {
                const key = kind.key as Exclude<Kind, 'other'>;
                return (
                  <tr key={key} className="border-t border-line">
                    <td className={td}>{kind.label}</td>
                    <td className={td}>{tokens(row.tokens[key])}</td>
                    <td className={td}>{row.model === '' ? '—' : money(row.cost_by_type[key])}</td>
                  </tr>
                );
              })}
              <tr className="border-t border-divider font-bold">
                <td className={td}>Total</td>
                <td className={td}>{tokens(row.total_tokens)}</td>
                <td className={td}>{money(row.cost_usd)}</td>
              </tr>
            </tbody>
          </table>
          {row.model !== '' && (
            <p className="m-0 text-xs text-neutral-700">
              Cache savings <strong className="font-mono text-text">{money(row.cache_savings_usd)}</strong>.{' '}
              <button
                type="button"
                onClick={onEditPrice}
                className="cursor-pointer border-0 bg-transparent p-0 text-xs font-semibold text-accent-700 underline"
              >
                Set a price for this model
              </button>
            </p>
          )}
          <DayBars
            label={`${modelLabel(model)} per day`}
            today={report.to}
            format={money}
            summary={[{ value: money(row.cost_usd), label: 'in this range' }]}
            series={[{ key: 'model', label: modelLabel(model), paint: { className: 'bg-accent' } }]}
            days={report.days.map((day) => {
              const one = day.by_model.find((entry) => entry.model === model);
              const cost = one?.cost_usd ?? 0;
              return {
                date: day.date,
                label: day.date.slice(5),
                short: day.date.slice(5),
                total: cost,
                extra: one ? [`${tokens(one.tokens)} tokens`] : [],
                parts: [{ key: 'model', label: modelLabel(model), value: cost, paint: { className: 'bg-accent' } }],
              };
            })}
          />
        </>
      )}
    </Modal>
  );
}

const hourLabel = (at: string) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/** Today, hour by hour: each hour's cost split by account. */
export function HourChart({
  report,
  paintOf,
  labelOf,
}: {
  report: AccountUsageReport;
  paintOf: (id: string | null) => DayPaint;
  labelOf: (id: string | null) => string;
}) {
  const hours = report.hours ?? [];
  const ids = [...new Set(hours.flatMap((hour) => hour.by_account.map((one) => one.account_id)))];
  const peak = hours.reduce<(typeof hours)[number] | undefined>(
    (best, hour) => (best === undefined || hour.cost_usd > best.cost_usd ? hour : best),
    undefined,
  );
  const total = hours.reduce((sum, hour) => sum + hour.cost_usd, 0);
  return (
    <DayBars
      label="Cost per hour"
      today={hours.at(-1)?.at ?? ''}
      format={money}
      summary={[
        { value: money(total), label: 'today' },
        ...(peak && peak.cost_usd > 0 ? [{ value: money(peak.cost_usd), label: `peak, ${hourLabel(peak.at)}` }] : []),
      ]}
      series={ids.map((id) => ({ key: String(id), label: labelOf(id), paint: paintOf(id) }))}
      days={hours.map((hour) => ({
        date: hour.at,
        label: hourLabel(hour.at),
        short: hourLabel(hour.at),
        total: hour.cost_usd,
        extra: [`${hour.runs} runs`, `${tokens(hour.tokens)} tokens`],
        parts: hour.by_account.map((one) => ({
          key: String(one.account_id),
          label: labelOf(one.account_id),
          value: one.cost_usd,
          paint: paintOf(one.account_id),
        })),
      }))}
    />
  );
}

type PriceDraft = Record<keyof UsagePrice, string>;
type AliasDraft = UsageModelAlias;

const PRICE_FIELDS: { key: Exclude<keyof UsagePrice, 'model'>; label: string }[] = [
  { key: 'input', label: 'Input' },
  { key: 'output', label: 'Output' },
  { key: 'cache_read', label: 'Cache read' },
  { key: 'cache_write', label: 'Cache write' },
];

const toDraft = (price: UsagePrice): PriceDraft => ({
  model: price.model,
  input: String(price.input),
  output: String(price.output),
  cache_read: String(price.cache_read),
  cache_write: String(price.cache_write),
});

const amount = (text: string): number | null => {
  const value = Number(text.trim());
  return text.trim() === '' || !Number.isFinite(value) || value < 0 || value > 10_000 ? null : value;
};

/**
 * Usage › Prices: the operator's price per million tokens for a model (matched by its id or the start of it), and Model
 * aliases that price a model id as another, such as a gateway's name for a known model.
 */
export function PricesDialog({ start, onClose }: { start?: string; onClose: () => void }) {
  const book = useUsagePrices();
  const save = useSaveUsagePrices();
  const [prices, setPrices] = useState<PriceDraft[] | null>(null);
  const [aliases, setAliases] = useState<AliasDraft[] | null>(null);
  useEffect(() => {
    if (!book.data || prices !== null) return;
    const had = book.data.prices.map(toDraft);
    const extra =
      start && start !== '' && !had.some((one) => one.model === start)
        ? [{ model: start, input: '', output: '', cache_read: '', cache_write: '' }]
        : [];
    setPrices([...had, ...extra]);
    setAliases(book.data.aliases);
  }, [book.data, prices, start]);

  const rows = prices ?? [];
  const links = aliases ?? [];
  const badPrice = rows.some(
    (row) => row.model.trim() === '' || PRICE_FIELDS.some((one) => amount(row[one.key]) === null),
  );
  const badAlias = links.some((one) => one.alias.trim() === '' || one.model.trim() === '');
  const setPrice = (at: number, change: Partial<PriceDraft>) =>
    setPrices(rows.map((row, index) => (index === at ? { ...row, ...change } : row)));
  const setAlias = (at: number, change: Partial<AliasDraft>) =>
    setAliases(links.map((row, index) => (index === at ? { ...row, ...change } : row)));

  return (
    <Modal title="Prices" onClose={onClose}>
      {book.isPending && <p className="m-0 text-xs text-neutral-700">Reading prices…</p>}
      {book.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          Could not read prices: {book.error.message}
        </p>
      )}
      {prices !== null && (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (badPrice || badAlias) return;
            save.mutate(
              {
                prices: rows.map((row) => ({
                  model: row.model.trim(),
                  input: amount(row.input) ?? 0,
                  output: amount(row.output) ?? 0,
                  cache_read: amount(row.cache_read) ?? 0,
                  cache_write: amount(row.cache_write) ?? 0,
                })),
                aliases: links.map((one) => ({ alias: one.alias.trim(), model: one.model.trim() })),
              },
              { onSuccess: onClose },
            );
          }}
        >
          <section aria-label="Model prices" className="flex flex-col gap-2">
            <h3 className="m-0 text-sm">Model prices</h3>
            <p className="m-0 text-xs text-neutral-700">
              Dollars per million tokens. A price covers every model id that starts with its name, and wins over the
              list price. Past usage is costed again at it.
            </p>
            {rows.map((row, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a draft row has no id until it is saved
              <div key={at} className="grid grid-cols-[2fr_repeat(4,1fr)_auto] items-center gap-1.5">
                <input
                  aria-label={`Model ${at + 1}`}
                  placeholder="model id"
                  value={row.model}
                  onChange={(event) => setPrice(at, { model: event.target.value })}
                  className={`${field} font-mono`}
                />
                {PRICE_FIELDS.map((one) => (
                  <input
                    key={one.key}
                    aria-label={`${one.label} price ${at + 1}`}
                    aria-invalid={amount(row[one.key]) === null}
                    placeholder={one.label}
                    inputMode="decimal"
                    value={row[one.key]}
                    onChange={(event) => setPrice(at, { [one.key]: event.target.value })}
                    className={`${field} aria-invalid:border-accent-400`}
                  />
                ))}
                <Button
                  className="px-2 py-1 text-xs"
                  aria-label={`Remove price ${at + 1}`}
                  onClick={() => setPrices(rows.filter((_, index) => index !== at))}
                >
                  Remove
                </Button>
              </div>
            ))}
            <div>
              <Button
                className="px-3 py-1 text-xs"
                onClick={() =>
                  setPrices([...rows, { model: '', input: '', output: '', cache_read: '', cache_write: '' }])
                }
              >
                Add price
              </Button>
            </div>
          </section>
          <section aria-label="Model aliases" className="flex flex-col gap-2">
            <h3 className="m-0 text-sm">Model aliases</h3>
            <p className="m-0 text-xs text-neutral-700">
              Model ids that start with the alias are priced as the model you name.
            </p>
            {links.map((one, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a draft row has no id until it is saved
              <div key={at} className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-1.5">
                <input
                  aria-label={`Alias ${at + 1}`}
                  placeholder="alias, such as my-gateway/opus"
                  value={one.alias}
                  onChange={(event) => setAlias(at, { alias: event.target.value })}
                  className={`${field} font-mono`}
                />
                <span className="text-xs text-neutral-700">priced as</span>
                <input
                  aria-label={`Priced as ${at + 1}`}
                  placeholder="claude-opus-4"
                  value={one.model}
                  onChange={(event) => setAlias(at, { model: event.target.value })}
                  className={`${field} font-mono`}
                />
                <Button
                  className="px-2 py-1 text-xs"
                  aria-label={`Remove alias ${at + 1}`}
                  onClick={() => setAliases(links.filter((_, index) => index !== at))}
                >
                  Remove
                </Button>
              </div>
            ))}
            <div>
              <Button className="px-3 py-1 text-xs" onClick={() => setAliases([...links, { alias: '', model: '' }])}>
                Add alias
              </Button>
            </div>
          </section>
          {(badPrice || badAlias) && (
            <p className="m-0 text-xs text-neutral-700">
              Every row needs a name, and each price a number from 0 to 10,000.
            </p>
          )}
          {save.isError && (
            <p role="alert" className="m-0 text-xs text-accent-700">
              Could not save prices: {save.error.message}
            </p>
          )}
          <div className="flex justify-end gap-2 border-t border-line pt-3">
            <Button className="px-3 py-1.5 text-xs" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              className="px-3 py-1.5 text-xs"
              disabled={badPrice || badAlias || save.isPending}
            >
              Save prices
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
