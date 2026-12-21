import { type ReactNode, useEffect, useState } from 'react';
import { Section } from '../app/page';
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  nativeLanguageName,
  SUPPORTED_LOCALES,
  SYSTEM_LANGUAGE,
} from '../i18n/locales';
import {
  DEFAULT_LANGUAGE,
  DEFAULT_TIMESTAMP_FORMAT,
  type TimestampFormat,
  timestampFormatSchema,
  useLanguageSetting,
  useTimestampFormat,
} from '../i18n/settings';
import { formatShortTimestamp } from '../i18n/time';
import { useT } from '../i18n/use-t';

const FIELD = 'w-44 rounded-md border border-line bg-surface px-2 py-1 text-xs text-text';

/** Settings › General › Language and time: the interface language and the clock, kept by this browser. */
export function LanguageSection() {
  const t = useT();
  const [language, setLanguage] = useLanguageSetting();
  const [format, setFormat] = useTimestampFormat();
  // A value this build no longer ships reads as System default, which is what it does.
  const languageValue = isSupportedLocale(language) ? language : SYSTEM_LANGUAGE;
  const now = useMinute();
  const formatLabels: Record<TimestampFormat, string> = {
    locale: t('language.systemDefault'),
    '12-hour': t('language.twelveHour'),
    '24-hour': t('language.twentyFourHour'),
  };
  return (
    <div id="language" className="mb-8 scroll-mt-6">
      <Section
        title={t('language.section')}
        sub={
          t.locale === DEFAULT_LOCALE ? undefined : (
            <span data-testid="machine-translated">{t('language.machineTranslated')}</span>
          )
        }
      >
        <div className="divide-y divide-line">
          <Row
            title={t('language.language')}
            text={t('language.languageHint')}
            reset={language === DEFAULT_LANGUAGE ? null : () => setLanguage(DEFAULT_LANGUAGE)}
            resetLabel={t('language.resetLanguage')}
            resetText={t('language.reset')}
          >
            <select
              aria-label={t('language.language')}
              value={languageValue}
              onChange={(event) => setLanguage(event.target.value)}
              className={FIELD}
            >
              <option value={SYSTEM_LANGUAGE}>{t('language.systemDefault')}</option>
              {SUPPORTED_LOCALES.map((locale) => (
                <option key={locale} value={locale} lang={locale}>
                  {nativeLanguageName(locale)}
                </option>
              ))}
            </select>
          </Row>
          <Row
            title={t('language.timeFormat')}
            text={t('language.timeFormatHint')}
            reset={format === DEFAULT_TIMESTAMP_FORMAT ? null : () => setFormat(DEFAULT_TIMESTAMP_FORMAT)}
            resetLabel={t('language.resetTimeFormat')}
            resetText={t('language.reset')}
            note={t('language.preview', { time: formatShortTimestamp(now, format) })}
          >
            <select
              aria-label={t('language.timeFormat')}
              value={format}
              onChange={(event) => setFormat(timestampFormatSchema.parse(event.target.value))}
              className={FIELD}
            >
              {timestampFormatSchema.options.map((option) => (
                <option key={option} value={option}>
                  {formatLabels[option]}
                </option>
              ))}
            </select>
          </Row>
        </div>
      </Section>
    </div>
  );
}

/** The current time, as an ISO string, redrawn each minute for the Time format preview. */
function useMinute(): string {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Row({
  title,
  text,
  note,
  reset,
  resetLabel,
  resetText,
  children,
}: {
  title: string;
  text: string;
  note?: string;
  reset: (() => void) | null;
  resetLabel: string;
  resetText: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
        {note && <div className="mt-0.5 font-mono text-[11px] text-neutral-600">{note}</div>}
      </div>
      {reset && (
        <button
          type="button"
          aria-label={resetLabel}
          title={resetLabel}
          onClick={reset}
          className="text-xs text-accent-700 hover:underline"
        >
          {resetText}
        </button>
      )}
      {children}
    </div>
  );
}
