import language from './language';
import time from './time';

/**
 * The English source text, by area. Each area is a file here and a JSON file per locale in `../translations/<locale>/`;
 * a component reads a message as `<area>.<key>`. Add a message here first: the catalog check fails until every other
 * locale has it.
 */
export const EN = {
  language,
  time,
} as const;

type Catalog = typeof EN;
type Area = keyof Catalog;

/** A message's name: `<area>.<key>`. */
export type MessageKey = { [A in Area]: `${A}.${Extract<keyof Catalog[A], string>}` }[Area];

/** Every English message under its `<area>.<key>`. */
export const EN_MESSAGES: Record<string, string> = Object.fromEntries(
  Object.entries(EN).flatMap(([area, messages]) =>
    Object.entries(messages).map(([key, text]) => [`${area}.${key}`, text]),
  ),
);
