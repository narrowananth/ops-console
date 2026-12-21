import { z } from 'zod';
import { readStored, useStored } from '../lib/remember';
import { DEFAULT_LOCALE } from './locales';

/**
 * Settings › General › Language: a locale this build ships, or `system`. Kept as any string, so a locale a later build
 * drops follows the host's languages instead of failing to parse.
 */
export const LANGUAGE_KEY = 'language';
export const languageSchema = z.string().min(1);
export const DEFAULT_LANGUAGE = DEFAULT_LOCALE;

/** Settings › General › Time format: the host's clock (`locale`), or 12- or 24-hour whatever the host says. */
export const TIMESTAMP_FORMAT_KEY = 'timestamp-format';
export const timestampFormatSchema = z.enum(['locale', '12-hour', '24-hour']);
export type TimestampFormat = z.infer<typeof timestampFormatSchema>;
export const DEFAULT_TIMESTAMP_FORMAT: TimestampFormat = 'locale';

export const readLanguage = () => readStored(LANGUAGE_KEY, languageSchema, DEFAULT_LANGUAGE);
export const readTimestampFormat = () =>
  readStored(TIMESTAMP_FORMAT_KEY, timestampFormatSchema, DEFAULT_TIMESTAMP_FORMAT);

export const useLanguageSetting = () => useStored(LANGUAGE_KEY, languageSchema, DEFAULT_LANGUAGE);
export const useTimestampFormat = () =>
  useStored(TIMESTAMP_FORMAT_KEY, timestampFormatSchema, DEFAULT_TIMESTAMP_FORMAT);
