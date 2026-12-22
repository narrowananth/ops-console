import {
  USAGE_MODEL_ALIASES,
  USAGE_PRICES,
  type UsageModelAlias,
  type UsagePrice,
  usageModelAliasesSchema,
  usagePricesSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

/** Under `settings`, so `settings.updated` reads it again. */
const PRICE_SETTINGS = [...queryKeys.settings, 'usage-prices'] as const;

export type UsagePriceBook = { prices: UsagePrice[]; aliases: UsageModelAlias[] };

const priceSettingsSchema = z.object({
  data: z
    .object({
      [USAGE_PRICES]: usagePricesSchema.optional(),
      [USAGE_MODEL_ALIASES]: usageModelAliasesSchema.optional(),
    })
    .loose(),
});

/** Usage › Prices: the operator's prices per model and the Model aliases. */
export function useUsagePrices() {
  return useQuery({
    queryKey: PRICE_SETTINGS,
    queryFn: () =>
      apiGet('/settings', priceSettingsSchema).then(
        (body): UsagePriceBook => ({
          prices: body.data[USAGE_PRICES] ?? [],
          aliases: body.data[USAGE_MODEL_ALIASES] ?? [],
        }),
      ),
  });
}

/** Saves the whole price book, then reads usage again so every figure is costed at it. */
export function useSaveUsagePrices() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (book: UsagePriceBook) =>
      apiSend('PATCH', '/settings', { [USAGE_PRICES]: book.prices, [USAGE_MODEL_ALIASES]: book.aliases }, z.unknown()),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.settings });
      void client.invalidateQueries({ queryKey: queryKeys.accountUsage });
    },
  });
}
