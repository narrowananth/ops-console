import {
  createVividThemeColors,
  getThemeColorsForMode,
  getThemeModes,
  isPublishableThemeId,
  THEME_COLOR_ROLES,
  THEME_CSS_HOOKS,
  THEME_CSS_MAX_LENGTH,
  type ThemeAppearance,
  type ThemeColorRole,
  themeColorToHex,
  themeCssLoadsRemoteFiles,
  updateThemeColorFamily,
} from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { useUi } from '../app/ui-store';
import { Button } from '../components/ui/button';
import { ColorPicker } from '../components/ui/color-picker';
import { Dropdown } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import { useCommand } from '../keybindings/commands';
import { usePublishTheme, useRemoveThemeBackground, useSetThemeBackground } from '../lib/themes-queries';
import {
  addMode,
  closeThemeEditor,
  removeMode,
  setEditorMinimized,
  toggleThemeEditor,
  updateDraft,
  useThemeEditor,
  validDraft,
  withModeColors,
} from './theme-editor';
import {
  allThemes,
  publishedFileOf,
  putThemeOn,
  removeCustomThemes,
  saveCustomTheme,
  themeSource,
  useThemes,
} from './themes';

/** `textMuted` as `Text muted`. */
export const roleLabel = (role: string) =>
  role.replace(/([A-Z])/g, ' $1').replace(/^./, (first) => first.toUpperCase());

/** The colour an element draws behind itself: its own background, or the nearest one behind it. */
function backgroundOf(element: Element | null): string | null {
  for (let at = element; at; at = at.parentElement) {
    const color = getComputedStyle(at).backgroundColor;
    if (color && color !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(color)) return color;
  }
  return null;
}

/** The theme's roles whose colour is what `element` draws: its text, its background or its border. */
function rolesAt(element: Element, colors: Readonly<Record<ThemeColorRole, string>>): ThemeColorRole[] {
  const style = getComputedStyle(element);
  const seen = new Set(
    [style.color, backgroundOf(element), style.borderTopColor]
      .flatMap((value) => (value ? [themeColorToHex(value)?.slice(0, 7)] : []))
      .filter(Boolean),
  );
  return THEME_COLOR_ROLES.filter((role) => seen.has(themeColorToHex(colors[role])?.slice(0, 7)));
}

/** The theme editor's window, over the page's bottom right. The shell mounts it; the shortcut opens and closes it. */
export function ThemeEditorHost() {
  useCommand('themeEditor.toggle', toggleThemeEditor);
  const { open, minimized } = useThemeEditor();
  const draft = useThemes((state) => state.draft);
  if (!open || !draft) return null;
  if (minimized) {
    return (
      <div className="fixed right-4 bottom-4 z-40 flex items-center gap-2 rounded-lg border border-line bg-popover px-3 py-2 text-sm shadow-xl">
        <span className="font-semibold">Theme editor</span>
        <span className="max-w-40 truncate text-neutral-700">{draft.label}</span>
        <Button className="px-2 py-1 text-xs" onClick={() => setEditorMinimized(false)}>
          Open
        </Button>
      </div>
    );
  }
  return <ThemeEditorWindow />;
}

function ThemeEditorWindow() {
  const draft = useThemes((state) => state.draft);
  const published = useThemes((state) => state.published);
  const { editing, mode } = useThemeEditor();
  const drawnMode = useUi((state) => state.theme);
  const [view, setView] = useState<'simple' | 'advanced'>(draft?.managed ? 'simple' : 'advanced');
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<ThemeColorRole[] | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const publish = usePublishTheme();
  const setBackground = useSetThemeBackground();
  const removeBackground = useRemoveThemeBackground();
  const backgrounds = useThemes((state) => state.backgrounds);

  // The page shows the mode being edited.
  useEffect(() => {
    if (drawnMode !== mode && draft && getThemeModes(draft).includes(drawnMode))
      useThemeEditor.setState({ mode: drawnMode });
  }, [drawnMode, mode, draft]);

  // Pick from page: the next click names the roles under the pointer instead of doing what it would.
  useEffect(() => {
    if (!inspecting) return;
    const click = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || box.current?.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      const colors = draft ? getThemeColorsForMode(draft, mode) : null;
      if (colors) {
        setPicked(rolesAt(target, colors));
        setView('advanced');
        setFilter('');
      }
      setInspecting(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInspecting(false);
    };
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
    document.documentElement.style.cursor = 'crosshair';
    return () => {
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
      document.documentElement.style.cursor = '';
    };
  }, [inspecting, draft, mode]);

  if (!draft) return null;
  const colors = getThemeColorsForMode(draft, mode) ?? draft.colors;
  const modes = getThemeModes(draft);
  const other: ThemeAppearance = mode === 'light' ? 'dark' : 'light';
  const isPublished = editing !== null && themeSource(editing) === 'published';
  const css = draft.css ?? '';
  const cssFetches = css !== '' && themeCssLoadsRemoteFiles(css);
  const mergeFrom = allThemes().filter((theme) => theme.id !== draft.id && getThemeColorsForMode(theme, other));
  const shownRoles = THEME_COLOR_ROLES.filter((role) => {
    if (picked) return picked.includes(role);
    const needle = filter.trim().toLowerCase();
    return needle === '' || roleLabel(role).toLowerCase().includes(needle) || role.toLowerCase().includes(needle);
  });

  const save = async (target: 'browser' | 'machine') => {
    const checked = validDraft(draft);
    if ('error' in checked) return setError(checked.error);
    setError(null);
    if (target === 'machine') {
      try {
        await publish.mutateAsync({ id: checked.theme.id, file: publishedFileOf(checked.theme) });
      } catch (cause) {
        return setError(cause instanceof Error ? cause.message : 'Could not publish the theme.');
      }
      // Published, the machine's copy is the one: a browser copy of the same id would hide it.
      if (themeSource(checked.theme.id) === 'custom') removeCustomThemes([checked.theme.id]);
    } else if (!saveCustomTheme(checked.theme)) {
      return setError("Couldn't save the theme in this browser. Storage may be full.");
    }
    closeThemeEditor();
    putThemeOn(checked.theme.id);
  };

  const chooseImage = async (image: File) => {
    setError(null);
    const checked = validDraft(draft);
    if ('error' in checked) return setError(checked.error);
    if (!isPublishableThemeId(checked.theme.id)) return setError('This theme id cannot be published.');
    try {
      // The image lives beside a Published theme, so the theme goes to the machine first.
      await publish.mutateAsync({ id: checked.theme.id, file: publishedFileOf(checked.theme) });
      await setBackground.mutateAsync({ id: checked.theme.id, image });
      if (themeSource(checked.theme.id) === 'custom') removeCustomThemes([checked.theme.id]);
      useThemeEditor.setState({ editing: checked.theme.id });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set the image.');
    }
  };

  const hasBackground = Boolean(backgrounds[draft.id]) && published.some((theme) => theme.id === draft.id);

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Theme editor"
      data-slot="popover"
      className="fixed right-4 bottom-4 z-40 flex max-h-[min(720px,calc(100vh-32px))] w-[380px] max-w-[calc(100vw-32px)] flex-col rounded-xl border border-line bg-popover text-sm text-text shadow-2xl"
    >
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="m-0 min-w-0 flex-1 truncate font-heading text-sm">Theme editor</h2>
        <Button variant="plain" className="px-2 py-1 text-xs" onClick={() => setEditorMinimized(true)}>
          Minimize
        </Button>
        <Button variant="plain" className="px-2 py-1 text-xs" onClick={closeThemeEditor}>
          Close
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Name
          <input
            value={draft.label}
            maxLength={48}
            onChange={(event) => updateDraft((theme) => ({ ...theme, label: event.target.value }))}
            className="rounded-md border border-divider bg-card px-2.5 py-1.5 text-sm font-normal text-text outline-none focus:border-accent-400"
          />
        </label>

        <div className="flex flex-wrap items-end gap-2">
          {modes.length > 1 ? (
            <Segmented
              label="Mode to edit"
              value={mode}
              onChange={(next) => {
                useThemeEditor.setState({ mode: next });
                useUi.getState().setThemeChoice(next);
              }}
              options={modes.map((one) => ({ value: one, label: one === 'light' ? 'Light' : 'Dark' }))}
            />
          ) : (
            <span className="text-xs text-neutral-700">For {mode} mode only</span>
          )}
          <span className="flex-1" />
          {modes.length > 1 ? (
            <Button className="px-2 py-1 text-xs" onClick={() => updateDraft((theme) => removeMode(theme, mode))}>
              Remove {mode} mode
            </Button>
          ) : (
            <Button className="px-2 py-1 text-xs" onClick={() => updateDraft((theme) => addMode(theme, other))}>
              Add {other} mode
            </Button>
          )}
        </div>
        {mergeFrom.length > 0 && (
          <Dropdown
            label={`Take ${other} mode from`}
            caption={`Take ${other} mode from`}
            value=""
            searchable
            options={[
              { value: '', label: 'Pick a theme…' },
              ...mergeFrom.map((theme) => ({ value: theme.id, label: theme.label })),
            ]}
            onChange={(id) => {
              const source = mergeFrom.find((theme) => theme.id === id);
              const from = source ? getThemeColorsForMode(source, other) : null;
              if (from) updateDraft((theme) => addMode(theme, other, from));
            }}
          />
        )}

        <div className="flex items-center gap-2">
          <Segmented
            label="Colours"
            hideLabel
            value={view}
            onChange={setView}
            options={[
              { value: 'simple', label: 'Simple', title: 'A background and an accent; the rest follows' },
              { value: 'advanced', label: 'Advanced', title: 'Every colour role' },
            ]}
          />
          <span className="flex-1" />
          <Button
            className="px-2 py-1 text-xs"
            aria-pressed={inspecting}
            title="Click anything on the page to see the colours it draws with"
            onClick={() => setInspecting((on) => !on)}
          >
            {inspecting ? 'Click the page…' : 'Pick from page'}
          </Button>
        </div>

        {view === 'simple' ? (
          <div className="flex flex-col gap-2">
            {(['canvas', 'accent'] as const).map((role) => (
              <div key={role} className="flex items-center justify-between gap-3">
                <span>{role === 'canvas' ? 'Background' : 'Accent'}</span>
                <ColorPicker
                  label={role === 'canvas' ? 'Background' : 'Accent'}
                  value={colors[role]}
                  onChange={(hex) =>
                    updateDraft((theme) => ({
                      ...withModeColors(
                        theme,
                        mode,
                        createVividThemeColors(
                          mode,
                          role === 'canvas' ? hex : colors.canvas,
                          role === 'accent' ? hex : colors.accent,
                        ),
                      ),
                      managed: true,
                    }))
                  }
                />
              </div>
            ))}
            <p className="m-0 text-xs text-neutral-700">Every other colour is worked out from these two.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {picked ? (
              <div className="flex items-center gap-2 text-xs text-neutral-700">
                <span className="flex-1">
                  {picked.length === 0 ? 'No colour role draws that.' : `${picked.length} roles draw that.`}
                </span>
                <Button className="px-2 py-1 text-xs" onClick={() => setPicked(null)}>
                  Show all
                </Button>
              </div>
            ) : (
              <input
                aria-label="Filter colour roles"
                placeholder="Filter colour roles"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                className="rounded-md border border-divider bg-card px-2.5 py-1.5 text-sm outline-none focus:border-accent-400"
              />
            )}
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {shownRoles.map((role) => (
                <li key={role} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-[13px]">{roleLabel(role)}</span>
                  <ColorPicker
                    label={roleLabel(role)}
                    value={colors[role]}
                    onChange={(hex) =>
                      updateDraft((theme) => ({
                        ...withModeColors(theme, mode, updateThemeColorFamily(mode, colors, role, hex)),
                        managed: false,
                      }))
                    }
                  />
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-col gap-1">
          <label htmlFor="theme-css" className="text-xs font-semibold">
            Custom CSS
          </label>
          <textarea
            id="theme-css"
            value={css}
            maxLength={THEME_CSS_MAX_LENGTH}
            spellCheck={false}
            rows={6}
            placeholder={'[data-slot="sidebar"] {\n  letter-spacing: 0.01em;\n}'}
            onChange={(event) =>
              updateDraft((theme) => {
                const { css: _css, ...rest } = theme;
                return event.target.value ? { ...rest, css: event.target.value } : rest;
              })
            }
            className="resize-y rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400"
          />
          {cssFetches && (
            <p role="alert" className="m-0 text-xs text-accent-700">
              This CSS loads files from elsewhere. The console leaves those parts out, so nothing on screen can be sent
              away.
            </p>
          )}
          <details className="text-xs text-neutral-700">
            <summary className="cursor-pointer">Selectors that stay stable</summary>
            <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
              {THEME_CSS_HOOKS.map((hook) => (
                <li key={hook.selector}>
                  <code className="font-mono">{hook.selector}</code>: {hook.styles}
                </li>
              ))}
            </ul>
          </details>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold">Background image</span>
          <p className="m-0 text-xs text-neutral-700">
            Shows behind a Session's conversation. The image is kept on this machine, so choosing one publishes the
            theme for every browser here.
          </p>
          <div className="flex gap-2">
            <Button
              className="px-2 py-1 text-xs"
              disabled={setBackground.isPending}
              onClick={() => file.current?.click()}
            >
              {hasBackground ? 'Change image…' : 'Choose image…'}
            </Button>
            {hasBackground && (
              <Button
                className="px-2 py-1 text-xs"
                disabled={removeBackground.isPending}
                onClick={() => removeBackground.mutate(draft.id)}
              >
                Remove image
              </Button>
            )}
            <input
              ref={file}
              type="file"
              hidden
              aria-label="Background image file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => {
                const image = event.target.files?.[0];
                event.target.value = '';
                if (image) void chooseImage(image);
              }}
            />
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-2 border-t border-line px-4 py-3">
        {error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button className="px-3 py-1.5 text-xs" onClick={closeThemeEditor}>
            Cancel
          </Button>
          {isPublished ? (
            <Button
              variant="primary"
              className="px-3 py-1.5 text-xs"
              disabled={publish.isPending}
              onClick={() => void save('machine')}
            >
              Save for this machine
            </Button>
          ) : (
            <>
              <Button
                className="px-3 py-1.5 text-xs"
                disabled={publish.isPending}
                title="Every browser on this machine gets the theme"
                onClick={() => void save('machine')}
              >
                Publish
              </Button>
              <Button variant="primary" className="px-3 py-1.5 text-xs" onClick={() => void save('browser')}>
                Save
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
