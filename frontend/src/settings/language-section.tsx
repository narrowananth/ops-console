import { type ReactNode, useEffect, useState } from 'react';
import { Section } from '../app/page';
import { Dropdown } from '../components/ui/dropdown';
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
import { settingAnchor } from './setting-row';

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
            anchor="language"
            title={t('language.language')}
            text={t('language.languageHint')}
            reset={language === DEFAULT_LANGUAGE ? null : () => setLanguage(DEFAULT_LANGUAGE)}
            resetLabel={t('language.resetLanguage')}
            resetText={t('language.reset')}
          >
            <Dropdown
              label={t('language.language')}
              className="min-w-40"
              value={languageValue}
              onChange={setLanguage}
              options={[
                { value: SYSTEM_LANGUAGE, label: t('language.systemDefault') },
                ...SUPPORTED_LOCALES.map((locale) => ({ value: locale, label: nativeLanguageName(locale) })),
              ]}
            />
          </Row>
          <Row
            anchor="time-format"
            title={t('language.timeFormat')}
            text={t('language.timeFormatHint')}
            reset={format === DEFAULT_TIMESTAMP_FORMAT ? null : () => setFormat(DEFAULT_TIMESTAMP_FORMAT)}
            resetLabel={t('language.resetTimeFormat')}
            resetText={t('language.reset')}
            note={t('language.preview', { time: formatShortTimestamp(now, format) })}
          >
            <Dropdown
              label={t('language.timeFormat')}
              className="min-w-40"
              value={format}
              onChange={setFormat}
              options={timestampFormatSchema.options.map((option) => ({ value: option, label: formatLabels[option] }))}
            />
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
  anchor,
  title,
  text,
  note,
  reset,
  resetLabel,
  resetText,
  children,
}: {
  /** The setting's id in `registry.ts`, for search. */
  anchor: string;
  title: string;
  text: string;
  note?: string;
  reset: (() => void) | null;
  resetLabel: string;
  resetText: string;
  children: ReactNode;
}) {
  return (
    <div id={settingAnchor(anchor)} className="flex scroll-mt-6 items-center gap-4 px-5 py-4">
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
