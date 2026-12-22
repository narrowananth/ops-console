import { type TokenCounts, type UsageModelAlias, type UsagePrice, UsagePriceSource } from '@ops-console/shared';
import { listPriceOf, type Price, UNKNOWN_PRICE } from './pricing';

/** Usage › Prices: the operator's prices and Model aliases, which the Usage page prices its rows with. */
export type PriceBook = { prices: UsagePrice[]; aliases: UsageModelAlias[] };

export const EMPTY_BOOK: PriceBook = { prices: [], aliases: [] };

export type ResolvedPrice = { price: Price; source: UsagePriceSource; pricedAs: string | null };

const PER_MILLION = 1_000_000;

/** The longest entry whose name is the id or starts it, case aside. */
function longest<T>(id: string, entries: T[], nameOf: (entry: T) => string): T | undefined {
  const lower = id.toLowerCase();
  return entries
    .filter((entry) => lower.startsWith(nameOf(entry).toLowerCase()))
    .sort((a, b) => nameOf(b).length - nameOf(a).length)[0];
}

const fromCustom = (price: UsagePrice): Price => ({
  input: price.input,
  output: price.output,
  cacheRead: price.cache_read,
  cacheWrite: price.cache_write,
});

/** A model id without aliases: the operator's price, else the list's, else the dearest family's. */
function direct(model: string, book: PriceBook): Omit<ResolvedPrice, 'pricedAs'> {
  const custom = longest(model, book.prices, (one) => one.model);
  if (custom) return { price: fromCustom(custom), source: UsagePriceSource.Custom };
  const listed = listPriceOf(model);
  if (!listed) return { price: UNKNOWN_PRICE, source: UsagePriceSource.Estimate };
  return { price: listed.price, source: listed.free ? UsagePriceSource.Unpriced : UsagePriceSource.List };
}

/**
 * The price a model id is costed at. A Model alias names the model it is priced as; the operator's price for that
 * model, or for the id itself, wins over the list. Aliases do not chain.
 */
export function resolvePrice(model: string, book: PriceBook): ResolvedPrice {
  const own = longest(model, book.prices, (one) => one.model);
  if (own) return { price: fromCustom(own), source: UsagePriceSource.Custom, pricedAs: null };
  const alias = longest(model, book.aliases, (one) => one.alias);
  if (alias) return { ...direct(alias.model, book), pricedAs: alias.model };
  return { ...direct(model, book), pricedAs: null };
}

/** What each kind of token cost at `price`. */
export function typeCosts(tokens: TokenCounts, price: Price): TokenCounts {
  return {
    input: (tokens.input * price.input) / PER_MILLION,
    output: (tokens.output * price.output) / PER_MILLION,
    cache_read: (tokens.cache_read * price.cacheRead) / PER_MILLION,
    cache_write: (tokens.cache_write * price.cacheWrite) / PER_MILLION,
  };
}

const total = (costs: TokenCounts) => costs.input + costs.output + costs.cache_read + costs.cache_write;

/**
 * A history row's cost and its split by kind of token. A row the operator's price or a Model alias covers is costed
 * again at that price; any other keeps the cost it was written with, as the history keeps the past, and its split is
 * scaled to that cost.
 */
export function rowCost(
  row: { model: string; tokens: TokenCounts; costUsd: number },
  book: PriceBook,
): { cost: number; byType: TokenCounts; savings: number; resolved: ResolvedPrice } {
  const resolved = resolvePrice(row.model, book);
  const typed = typeCosts(row.tokens, resolved.price);
  const repriced = resolved.source === UsagePriceSource.Custom || resolved.pricedAs !== null;
  const cost = repriced ? total(typed) : row.costUsd;
  const sum = total(typed);
  const scale = repriced || sum === 0 ? 1 : cost / sum;
  const byType = {
    input: typed.input * scale,
    output: typed.output * scale,
    cache_read: typed.cache_read * scale,
    cache_write: typed.cache_write * scale,
  };
  const savings =
    ((row.tokens.cache_read * Math.max(resolved.price.input - resolved.price.cacheRead, 0)) / PER_MILLION) * scale;
  return { cost, byType, savings, resolved };
}
