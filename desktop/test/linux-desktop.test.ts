import { describe, expect, it } from 'vitest';
import { bringToFront, type FrontWindow } from '../src/foreground';
import {
  colorSchemeChange,
  gnomeHourCycle,
  isGnome,
  primaryPasteEnabled,
  type RunSync,
  readColorScheme,
  watchColorScheme,
  withHourCycle,
} from '../src/linux-desktop';

const GNOME = { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' };
const KDE = { XDG_CURRENT_DESKTOP: 'KDE' };

/** A RunSync answering from a table keyed by the program and its arguments; anything else fails. */
function runner(answers: Record<string, string>): RunSync & { calls: string[] } {
  const calls: string[] = [];
  const run = ((file: string, args: string[]) => {
    const key = [file, ...args].join(' ');
    calls.push(key);
    return answers[key] ?? null;
  }) as RunSync & { calls: string[] };
  run.calls = calls;
  return run;
}

describe('the Linux desktop settings', () => {
  it('knows a GNOME session among the listed desktops', () => {
    expect(isGnome(GNOME)).toBe(true);
    expect(isGnome({ XDG_CURRENT_DESKTOP: 'gnome' })).toBe(true);
    expect(isGnome(KDE)).toBe(false);
    expect(isGnome({})).toBe(false);
  });

  it("reads GNOME's clock format, and only in GNOME on Linux", () => {
    const key = 'gsettings get org.gnome.desktop.interface clock-format';
    expect(gnomeHourCycle('linux', GNOME, runner({ [key]: "'12h'\n" }))).toBe('h12');
    expect(gnomeHourCycle('linux', GNOME, runner({ [key]: "'24h'\n" }))).toBe('h23');
    expect(gnomeHourCycle('linux', GNOME, runner({}))).toBeNull();
    const elsewhere = runner({ [key]: "'12h'" });
    expect(gnomeHourCycle('linux', KDE, elsewhere)).toBeNull();
    expect(gnomeHourCycle('darwin', GNOME, elsewhere)).toBeNull();
    expect(elsewhere.calls).toEqual([]);
  });

  it('puts the clock into the regional locale the page formats times with', () => {
    expect(withHourCycle('en-US', 'h23')).toBe('en-US-u-hc-h23');
    expect(withHourCycle('de-DE', 'h12')).toBe('de-DE-u-hc-h12');
    expect(withHourCycle('en-US', null)).toBe('en-US');
    expect(withHourCycle('not a locale!', 'h12')).toBe('not a locale!');
    expect(
      new Intl.DateTimeFormat(withHourCycle('en-US', 'h23'), { hour: 'numeric' }).resolvedOptions().hourCycle,
    ).toBe('h23');
  });

  it('turns middle-click paste off only when the desktop says so', () => {
    const gsettings = 'gsettings get org.gnome.desktop.interface gtk-enable-primary-paste';
    const dconf = 'dconf read /org/gnome/desktop/interface/gtk-enable-primary-paste';
    expect(primaryPasteEnabled('linux', GNOME, runner({ [gsettings]: 'false\n' }))).toBe(false);
    expect(primaryPasteEnabled('linux', GNOME, runner({ [gsettings]: 'true\n' }))).toBe(true);
    // Outside GNOME an unset key (dconf prints nothing) keeps it on, even where the schema's default is off.
    expect(primaryPasteEnabled('linux', KDE, runner({ [dconf]: '', [gsettings]: 'false' }))).toBe(true);
    expect(primaryPasteEnabled('linux', KDE, runner({ [dconf]: 'false\n' }))).toBe(false);
    // Without dconf, the effective value.
    expect(primaryPasteEnabled('linux', KDE, runner({ [gsettings]: 'false' }))).toBe(false);
    expect(primaryPasteEnabled('linux', GNOME, runner({}))).toBe(true);
    expect(primaryPasteEnabled('win32', GNOME, runner({ [gsettings]: 'false' }))).toBe(true);
  });

  it("reads the portal's color scheme from ReadOne's and Read's replies", () => {
    expect(readColorScheme('(<uint32 1>,)\n')).toBe('dark');
    expect(readColorScheme('(<<uint32 2>>,)\n')).toBe('light');
    expect(readColorScheme('(<uint32 0>,)')).toBeNull();
    expect(readColorScheme('')).toBeNull();
  });

  it("reads a color-scheme change from gdbus monitor's lines and ignores the rest", () => {
    const line = (namespace: string, key: string, value: number) =>
      `/org/freedesktop/portal/desktop: org.freedesktop.portal.Settings.SettingChanged ('${namespace}', '${key}', <uint32 ${value}>)`;
    expect(colorSchemeChange(line('org.freedesktop.appearance', 'color-scheme', 1))).toBe('dark');
    expect(colorSchemeChange(line('org.freedesktop.appearance', 'color-scheme', 0))).toBeNull();
    expect(colorSchemeChange(line('org.freedesktop.appearance', 'accent-color', 1))).toBeUndefined();
    expect(colorSchemeChange(line('org.gnome.desktop.interface', 'color-scheme', 1))).toBeUndefined();
    expect(colorSchemeChange('Monitoring signals on object /org/freedesktop/portal/desktop')).toBeUndefined();
  });

  it('applies the read scheme, then each change; an older portal answers Read', () => {
    const applied: unknown[] = [];
    let emit: (line: string) => void = () => undefined;
    let stopped = false;
    const read =
      'gdbus call --session --dest org.freedesktop.portal.Desktop --object-path /org/freedesktop/portal/desktop --method org.freedesktop.portal.Settings.Read org.freedesktop.appearance color-scheme';
    const stop = watchColorScheme({
      run: runner({ [read]: '(<<uint32 1>>,)' }),
      monitor: (onLine) => {
        emit = onLine;
        return () => {
          stopped = true;
        };
      },
      apply: (scheme) => applied.push(scheme),
    });
    emit(
      "/org/freedesktop/portal/desktop: org.freedesktop.portal.Settings.SettingChanged ('org.freedesktop.appearance', 'color-scheme', <uint32 2>)",
    );
    expect(applied).toEqual(['dark', 'light']);
    stop();
    expect(stopped).toBe(true);
  });

  it('leaves the theme alone without a portal', () => {
    const applied: unknown[] = [];
    watchColorScheme({ run: runner({}), monitor: () => () => undefined, apply: (scheme) => applied.push(scheme) });
    expect(applied).toEqual([]);
  });
});

describe('bringing a window to the front', () => {
  function fakeWindow(minimized = false): FrontWindow & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      isMinimized: () => minimized,
      restore: () => calls.push('restore'),
      show: () => calls.push('show'),
      focus: () => calls.push('focus'),
      moveTop: () => calls.push('moveTop'),
      setAlwaysOnTop: (flag) => calls.push(`top:${flag}`),
    };
  }

  it('makes the window briefly topmost on Windows, past the focus-stealing rule', () => {
    const win = fakeWindow(true);
    bringToFront(win, 'win32', () => win.calls.push('activate'));
    expect(win.calls).toEqual(['restore', 'show', 'top:true', 'focus', 'moveTop', 'top:false']);
  });

  it('activates the app on macOS and focuses on Linux', () => {
    const mac = fakeWindow();
    bringToFront(mac, 'darwin', () => mac.calls.push('activate'));
    expect(mac.calls).toEqual(['show', 'activate', 'focus']);
    const linux = fakeWindow();
    bringToFront(linux, 'linux', () => linux.calls.push('activate'));
    expect(linux.calls).toEqual(['show', 'focus']);
  });
});
