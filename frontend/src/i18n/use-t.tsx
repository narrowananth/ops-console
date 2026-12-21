import { Fragment, type ReactNode, useMemo, useSyncExternalStore } from 'react';
import type { MessageKey } from './en';
import type { MessageValue, TagRenderer } from './message-format';
import { i18nSnapshot, subscribeI18n, t, tParts } from './runtime';

export type Translate = {
  /** A message as text. */
  (key: MessageKey, values?: Record<string, MessageValue>): string;
  /** A message with tags the caller draws (`<link>…</link>`) or values that are elements. */
  rich: (
    key: MessageKey,
    values?: Record<string, MessageValue>,
    tags?: Record<string, TagRenderer<ReactNode>>,
  ) => ReactNode;
  /** The catalog in use. */
  locale: string;
  /** The locale for dates and numbers; undefined is the host's own. */
  formattingLocale: string | undefined;
};

/** The interface language's messages; the component redraws when the Language setting changes. */
export function useT(): Translate {
  const snapshot = useSyncExternalStore(subscribeI18n, i18nSnapshot);
  return useMemo(() => {
    const translate = ((key: MessageKey, values?: Record<string, MessageValue>) => t(key, values)) as Translate;
    translate.rich = (key, values = {}, tags = {}) => {
      const parts = tParts<ReactNode>(key, values, tags);
      if (parts.length === 1) return parts[0];
      // biome-ignore lint/suspicious/noArrayIndexKey: a message's parts keep their order; the place is their identity.
      return parts.map((part, index) => <Fragment key={index}>{part}</Fragment>);
    };
    translate.locale = snapshot.catalogLocale;
    translate.formattingLocale = snapshot.formattingLocale;
    return translate;
  }, [snapshot]);
}

/** The locale dates and numbers format with; undefined is the host's own. */
export function useFormattingLocale(): string | undefined {
  return useSyncExternalStore(subscribeI18n, i18nSnapshot).formattingLocale;
}
