import { DEFAULT_LOCALE } from './locales';
import { getCatalogLocale, systemLocales, t } from './runtime';
import type { TimestampFormat } from './settings';

/**
 * Times and dates as the Time format setting and the host's region say: `locale` follows the host's clock, `12-hour`
 * and `24-hour` force one. Times read the host's regional locale (the OS's in the desktop app), not the interface
 * language, as t3code does; words around them ("yesterday at …") are in the interface language.
 */

function timeOptions(timestampFormat: TimestampFormat, includeSeconds: boolean): Intl.DateTimeFormatOptions {
  const base: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
  };
  return timestampFormat === 'locale' ? base : { ...base, hour12: timestampFormat === '12-hour' };
}

function resolveTimestampLocale(tag: string | null | undefined): string | undefined {
  const trimmed = tag?.trim();
  if (!trimmed) return undefined;
  try {
    // A malformed tag throws; a valid one ICU lacks data for falls back on its own.
    Intl.DateTimeFormat.supportedLocalesOf([trimmed]);
    return trimmed;
  } catch {
    return undefined;
  }
}

let cachedTimestampLocale: { value: string | undefined } | null = null;

/** The host's regional locale: the OS's in the desktop app, the browser's otherwise (undefined). */
export function timestampLocale(): string | undefined {
  cachedTimestampLocale ??= { value: resolveTimestampLocale(systemLocales().locale) };
  return cachedTimestampLocale.value;
}

const WEEKDAY_INDEXES = [0, 1, 2, 3, 4, 5, 6] as const;
type WeekdayIndex = (typeof WEEKDAY_INDEXES)[number];
type LocaleWithWeekInfo = Intl.Locale & {
  readonly weekInfo?: { readonly firstDay: number };
  getWeekInfo?: () => { readonly firstDay: number };
};

/** The host region's first weekday as a `Date#getDay` index (0 is Sunday); undefined where the runtime has no data. */
export function weekStartsOn(locale: string | undefined = timestampLocale()): WeekdayIndex | undefined {
  try {
    const resolved: LocaleWithWeekInfo = new Intl.Locale(locale ?? Intl.DateTimeFormat().resolvedOptions().locale);
    // Week info counts Monday as 1 and Sunday as 7.
    const firstDay = resolved.getWeekInfo?.().firstDay ?? resolved.weekInfo?.firstDay;
    return firstDay === undefined ? undefined : WEEKDAY_INDEXES[firstDay % 7];
  } catch {
    return undefined;
  }
}

// A formatter keeps the zone it was built in, so default-zone formatters run in UTC on the wall-clock time.
const wallClockAsUtc = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000);

const formatters = new Map<string, Intl.DateTimeFormat>();

function timeFormatter(
  timestampFormat: TimestampFormat,
  includeSeconds: boolean,
  timeZone = 'UTC',
  locale = timestampLocale(),
): Intl.DateTimeFormat {
  const key = `${timestampFormat}:${includeSeconds}:${timeZone}:${locale ?? ''}`;
  const cached = formatters.get(key);
  if (cached) return cached;
  // `locale` in another language keeps the host's clock, so a German interface on a 12-hour Mac stays 12-hour.
  const hourCycle =
    timestampFormat === 'locale' && locale !== timestampLocale()
      ? timeFormatter(timestampFormat, includeSeconds).resolvedOptions().hourCycle
      : undefined;
  const formatter = new Intl.DateTimeFormat(locale, {
    ...timeOptions(timestampFormat, includeSeconds),
    ...(hourCycle === undefined ? {} : { hourCycle }),
    timeZone,
  });
  formatters.set(key, formatter);
  return formatter;
}

export function parseTimestampDate(isoDate: string): Date | null {
  const date = new Date(isoDate);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatTime(date: Date, timestampFormat: TimestampFormat, timeZone?: string, seconds = false): string {
  return timeZone
    ? timeFormatter(timestampFormat, seconds, timeZone).format(date)
    : timeFormatter(timestampFormat, seconds).format(wallClockAsUtc(date));
}

/** Whether times show with AM and PM under this setting. */
export function resolveHour12(timestampFormat: TimestampFormat): boolean {
  return timeFormatter(timestampFormat, false).resolvedOptions().hour12 ?? false;
}

/** `2:05 PM` or `14:05`. `locale` formats in another region, such as the interface language's. */
export function formatShortTimestamp(isoDate: string, timestampFormat: TimestampFormat, locale?: string): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return '';
  return timeFormatter(timestampFormat, false, 'UTC', locale).format(wallClockAsUtc(date));
}

/** `2:05:09 PM`: a time to the second, as a log line or a status check shows it. */
export function formatTimeWithSeconds(isoDate: string, timestampFormat: TimestampFormat): string {
  const date = parseTimestampDate(isoDate);
  return date ? formatTime(date, timestampFormat, undefined, true) : '';
}

/** The date and time in full, in the host region's own form. */
export function formatFullTimestamp(isoDate: string, timestampFormat: TimestampFormat): string {
  return new Date(isoDate).toLocaleString(
    timestampLocale(),
    timestampFormat === 'locale' ? undefined : { hour12: timestampFormat === '12-hour' },
  );
}

const dateTimeFormatters = new Map<TimestampFormat, Intl.DateTimeFormat>();

/** `Dec 21, 2026, 2:05 PM`. */
export function formatDateTimeTimestamp(isoDate: string, timestampFormat: TimestampFormat): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return '';
  let formatter = dateTimeFormatters.get(timestampFormat);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(timestampLocale(), {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
      ...(timestampFormat === 'locale' ? {} : { hour12: timestampFormat === '12-hour' }),
    });
    dateTimeFormatters.set(timestampFormat, formatter);
  }
  return formatter.format(wallClockAsUtc(date));
}

/** A wall-clock `H:MM` naming no date or zone, such as a daily time, in the setting's clock. */
export function formatTimeOfDay(timeOfDay: string, timestampFormat: TimestampFormat): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeOfDay);
  if (!match) return timeOfDay;
  return timeFormatter(timestampFormat, false).format(Date.UTC(2000, 0, 1, Number(match[1]), Number(match[2])));
}

// English keeps its ordinal day-before-month form; other languages use their own long date.
const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });
const longDates = new Map<string, Intl.DateTimeFormat>();

function ordinalSuffix(day: number): string {
  const lastTwo = day % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return 'th';
  return day % 10 === 1 ? 'st' : day % 10 === 2 ? 'nd' : day % 10 === 3 ? 'rd' : 'th';
}

/** A message's time with its date, for a tip: `2:05 PM, 21st December 2026`. */
export function formatChatTimestampTooltip(isoDate: string, timestampFormat: TimestampFormat): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return '';
  const time = formatTime(date, timestampFormat);
  const locale = getCatalogLocale();
  if (locale !== DEFAULT_LOCALE) {
    let formatter = longDates.get(locale);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
      longDates.set(locale, formatter);
    }
    return t('time.timeThenDate', { time, date: formatter.format(wallClockAsUtc(date)) });
  }
  const day = date.getDate();
  return `${time}, ${day}${ordinalSuffix(day)} ${monthName.format(wallClockAsUtc(date))} ${date.getFullYear()}`;
}

type CalendarDay = { year: number /** Days since the epoch, whole across DST shifts. */; index: number };

function calendarDay(date: Date, timeZone: string | undefined): CalendarDay {
  if (!timeZone) {
    const year = date.getFullYear();
    return { year, index: Date.UTC(year, date.getMonth(), date.getDate()) / 86_400_000 };
  }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(date)
    .reduce<Record<string, number>>((all, part) => Object.assign(all, { [part.type]: Number(part.value) }), {});
  const year = parts.year ?? 0;
  return { year, index: Date.UTC(year, (parts.month ?? 1) - 1, parts.day ?? 1) / 86_400_000 };
}

function formatNumericDate(date: Date, sameYear: boolean, timeZone: string | undefined): string {
  const options: Intl.DateTimeFormatOptions = sameYear
    ? { month: 'numeric', day: 'numeric' }
    : { month: 'numeric', day: 'numeric', year: 'numeric' };
  return timeZone
    ? new Intl.DateTimeFormat(timestampLocale(), { ...options, timeZone }).format(date)
    : new Intl.DateTimeFormat(timestampLocale(), { ...options, timeZone: 'UTC' }).format(wallClockAsUtc(date));
}

/** Today `2:05 PM`; yesterday `yesterday at 2:05 PM`; before that `12/19 2:05 PM`, with the year when not this one. */
export function formatDayAwareTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  nowMs: number = Date.now(),
  timeZone?: string,
): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return '';
  const time = formatTime(date, timestampFormat, timeZone);
  const today = calendarDay(new Date(nowMs), timeZone);
  const day = calendarDay(date, timeZone);
  const diff = today.index - day.index;
  if (diff <= 0) return time;
  if (diff === 1) return t('time.yesterdayAt', { time });
  return `${formatNumericDate(date, day.year === today.year, timeZone)} ${time}`;
}

/** A time ahead: today `2:05 PM`, tomorrow `tomorrow at 2:05 PM`, later `12/24 2:05 PM`; a past one as above. */
export function formatUpcomingTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  nowMs: number = Date.now(),
  timeZone?: string,
): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return '';
  const time = formatTime(date, timestampFormat, timeZone);
  const today = calendarDay(new Date(nowMs), timeZone);
  const day = calendarDay(date, timeZone);
  const diff = day.index - today.index;
  if (diff < 0) return formatDayAwareTimestamp(isoDate, timestampFormat, nowMs, timeZone);
  if (diff === 0) return time;
  if (diff === 1) return t('time.tomorrowAt', { time });
  return `${formatNumericDate(date, day.year === today.year, timeZone)} ${time}`;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const unitMs = (elapsedMs: number) => (elapsedMs < HOUR_MS ? MINUTE_MS : elapsedMs < DAY_MS ? HOUR_MS : DAY_MS);

/** Elapsed time floored to the precision `formatRelativeTime` shows; equal labels give equal values. */
export function relativeTimeElapsedMs(isoDate: string, nowMs: number = Date.now()): number | null {
  const date = parseTimestampDate(isoDate);
  if (!date) return null;
  const elapsed = Math.max(0, nowMs - date.getTime());
  const unit = unitMs(elapsed);
  return Math.floor(elapsed / unit) * unit;
}

/** How long until the relative label changes, at most a day, so a ticker sleeps that long. */
export function msUntilRelativeTimeChange(isoDate: string, nowMs: number = Date.now()): number | null {
  const date = parseTimestampDate(isoDate);
  if (!date) return null;
  const elapsed = Math.max(0, nowMs - date.getTime());
  const unit = unitMs(elapsed);
  return Math.min(date.getTime() + (Math.floor(elapsed / unit) + 1) * unit - nowMs, DAY_MS);
}

const seconds = (count: number) => t('time.secondsShort', { count });
const minutes = (count: number) => t('time.minutesShort', { count });
const hours = (count: number) => t('time.hoursShort', { count });
const days = (count: number) => t('time.daysShort', { count });

function elapsedLabel(elapsedMs: number): string {
  const secs = Math.floor(elapsedMs / 1000);
  if (secs < 60) return t('time.justNow');
  const mins = Math.floor(secs / 60);
  if (mins < 60) return t('time.minutesAgo', { count: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return t('time.hoursAgo', { count: hrs });
  return t('time.daysAgo', { count: Math.floor(hrs / 24) });
}

/** `label` is the whole phrase (`5m ago`); `value` and `suffix` split it for a styled layout. */
export type RelativeTimeParts = { value: string; suffix: string | null; label: string };

export function formatRelativeElapsed(elapsedMs: number): RelativeTimeParts {
  const label = elapsedLabel(elapsedMs);
  const secs = Math.floor(elapsedMs / 1000);
  if (secs < 60) return { value: label, suffix: null, label };
  const ago = t('time.ago');
  const mins = Math.floor(secs / 60);
  if (mins < 60) return { value: minutes(mins), suffix: ago, label };
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return { value: hours(hrs), suffix: ago, label };
  return { value: days(Math.floor(hrs / 24)), suffix: ago, label };
}

export function formatRelativeTime(isoDate: string, nowMs: number = Date.now()): RelativeTimeParts | null {
  const elapsed = relativeTimeElapsedMs(isoDate, nowMs);
  return elapsed === null ? null : formatRelativeElapsed(elapsed);
}

/** `just now`, `5m ago`, `3h ago`, `2d ago`. */
export function formatRelativeTimeLabel(isoDate: string, nowMs: number = Date.now()): string {
  const elapsed = relativeTimeElapsedMs(isoDate, nowMs);
  return elapsed === null ? '' : elapsedLabel(elapsed);
}

/** `just now` under 5 seconds, then `42s`, `5m`, `3h`, `2d`. */
export function formatElapsedDurationLabel(isoDate: string, nowMs: number = Date.now()): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return '';
  const diff = nowMs - date.getTime();
  const secs = Math.floor(diff / 1000);
  if (diff <= 0 || secs < 5) return t('time.justNow');
  if (secs < 60) return seconds(secs);
  const mins = Math.floor(secs / 60);
  if (mins < 60) return minutes(mins);
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hours(hrs);
  return days(Math.floor(hrs / 24));
}

/** `Expires in 2h 5m`, `Expires in a moment`, `Expired`. */
export function formatExpiresInLabel(isoDate: string, nowMs: number = Date.now()): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return '';
  const diff = date.getTime() - nowMs;
  if (diff <= 0) return t('time.expired');
  const total = Math.floor(diff / 1000);
  if (total < 5) return t('time.expiresInAMoment');
  const parts: string[] = [];
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) parts.push(days(d));
  if (h > 0) parts.push(hours(h));
  if (m > 0) parts.push(minutes(m));
  if (s > 0) parts.push(seconds(s));
  return t('time.expiresIn', { duration: parts.join(' ') });
}
