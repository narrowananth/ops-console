import {
  getThemeColorsForMode,
  getThemeModes,
  OPEN_VSX_SORTS,
  type OpenVsxSort,
  pairVsCodeThemes,
  parseThemeFile,
  parseThemeImport,
  renameTheme,
  resolveThemeLabelCollisions,
  STANDARD_THEME_ID,
  type ThemeAppearance,
  type ThemeDefinition,
  themeFileOf,
  withInstalledThemeId,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Section } from '../app/page';
import { type ThemeChoice, useUi } from '../app/ui-store';
import { createTheme, duplicateTheme, editTheme } from '../appearance/theme-editor';
import {
  allThemes,
  freeThemeId,
  pickTheme,
  putThemeOn,
  removeCustomThemes,
  saveCustomTheme,
  type ThemeSource,
  themeSource,
  useThemes,
} from '../appearance/themes';
import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { Dropdown } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import {
  useImportOpenVsx,
  useOpenVsxSearch,
  useSetEnvironmentTheme,
  useThemesState,
  useUnpublishTheme,
} from '../lib/themes-queries';
import { NotifyRow } from './general-pane';
import { ThemeCircle, ThemeWireframe } from './theme-preview';

const MODES: { value: ThemeChoice; label: string; title: string }[] = [
  { value: 'system', label: 'System', title: "Follow this machine's light or dark setting as it changes" },
  { value: 'light', label: 'Light', title: 'Always light' },
  { value: 'dark', label: 'Dark', title: 'Always dark' },
];

const SOURCE_TAG: Record<ThemeSource, string> = {
  standard: 'Standard',
  'built-in': 'Built-in',
  published: 'This machine',
  custom: 'This browser',
};

/** Downloads a theme as the file Import reads back. */
function exportTheme(theme: ThemeDefinition): void {
  const blob = new Blob([`${JSON.stringify(themeFileOf(theme), null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${theme.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Settings › Appearance › Theme: the mode, the theme for each mode, and the library of themes. */
export function ThemesSection() {
  const choice = useUi((state) => state.themeChoice);
  const setChoice = useUi((state) => state.setThemeChoice);
  const state = useThemes();
  const themes = allThemes(state);
  const forMode = (mode: ThemeAppearance) =>
    themes
      .filter((theme) => getThemeColorsForMode(theme, mode))
      .map((theme) => ({ value: theme.id, label: theme.label, tag: SOURCE_TAG[themeSource(theme.id, state)] }));
  return (
    <div id="theme" className="mb-8 scroll-mt-6">
      <Section title="Theme" sub="Light, dark, or as this machine is set, and the colours for each.">
        <NotifyRow
          title="Mode"
          text="System follows the machine's setting as it changes. The sidebar's light/dark button picks Light or Dark."
        >
          <Segmented label="Theme" hideLabel value={choice} onChange={setChoice} options={MODES} />
        </NotifyRow>
        {(['light', 'dark'] as const).map((mode) => (
          <NotifyRow
            key={mode}
            title={mode === 'light' ? 'Light theme' : 'Dark theme'}
            text={`The colours the console draws in ${mode} mode.`}
          >
            <Dropdown
              label={mode === 'light' ? 'Light theme' : 'Dark theme'}
              value={state.picks[mode]}
              searchable
              defaultValue={STANDARD_THEME_ID}
              options={forMode(mode)}
              onChange={(id) => pickTheme(mode, id)}
            />
          </NotifyRow>
        ))}
      </Section>
      <ThemeLibrary themes={themes} />
      <OpenVsxSection />
    </div>
  );
}

function ThemeLibrary({ themes }: { themes: ThemeDefinition[] }) {
  const state = useThemes();
  const mode = useUi((ui) => ui.theme);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const unpublish = useUnpublishTheme();
  const environment = useSetEnvironmentTheme();
  const server = useThemesState();

  const custom = themes.filter((theme) => themeSource(theme.id, state) === 'custom');
  const collections = [
    ...new Map(custom.flatMap((theme) => (theme.collection ? [[theme.collection.id, theme.collection]] : []))).values(),
  ];

  const removeSelected = () => {
    if (!removeCustomThemes([...selected])) return setNotice("Couldn't remove the themes. Try again.");
    setNotice(`Removed ${selected.size} ${selected.size === 1 ? 'theme' : 'themes'}.`);
    setSelected(new Set());
    setSelecting(false);
  };

  return (
    <Section
      title="Themes"
      sub="Built-in themes, the ones published on this machine, and the ones this browser keeps."
      aside={
        <div className="flex flex-wrap gap-2">
          <Button className="px-3 py-1.5 text-xs" onClick={createTheme}>
            Create theme
          </Button>
          <Button className="px-3 py-1.5 text-xs" onClick={() => setImporting(true)}>
            Import…
          </Button>
          {custom.length > 0 && (
            <Button
              className="px-3 py-1.5 text-xs"
              aria-pressed={selecting}
              onClick={() => {
                setSelecting(!selecting);
                setSelected(new Set());
              }}
            >
              {selecting ? 'Done' : 'Select'}
            </Button>
          )}
        </div>
      }
    >
      {notice && (
        <p role="status" className="m-0 px-5 pt-3 text-xs text-neutral-700">
          {notice}
        </p>
      )}
      {selecting && (
        <div className="flex flex-wrap items-center gap-2 px-5 pt-3 text-xs">
          <span className="text-neutral-700">{selected.size} selected</span>
          <Button className="px-2 py-1 text-xs" disabled={selected.size === 0} onClick={removeSelected}>
            Remove selected
          </Button>
          {collections.map((collection) => (
            <Button
              key={collection.id}
              className="px-2 py-1 text-xs"
              onClick={() =>
                setSelected(
                  new Set(custom.filter((theme) => theme.collection?.id === collection.id).map((theme) => theme.id)),
                )
              }
            >
              Select {collection.label}
            </Button>
          ))}
        </div>
      )}
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 p-5">
        {themes.map((theme) => {
          const source = themeSource(theme.id, state);
          const modes = getThemeModes(theme);
          const shownMode = modes.includes(mode) ? mode : theme.appearance;
          const colors = getThemeColorsForMode(theme, shownMode) ?? theme.colors;
          const inUse = (['light', 'dark'] as const).filter((one) => state.picks[one] === theme.id);
          const removable = source === 'custom' || source === 'published';
          return (
            <li
              key={theme.id}
              aria-label={theme.label}
              className={`flex flex-col gap-2 rounded-lg border bg-card p-3 ${inUse.length > 0 ? 'border-accent-400' : 'border-line'}`}
            >
              <div className="flex items-center gap-2.5">
                {selecting && source === 'custom' && (
                  <Checkbox
                    label={`Select ${theme.label}`}
                    checked={selected.has(theme.id)}
                    onChange={(on) => {
                      const next = new Set(selected);
                      if (on) next.add(theme.id);
                      else next.delete(theme.id);
                      setSelected(next);
                    }}
                  />
                )}
                <ThemeCircle colors={colors} mode={shownMode} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{theme.label}</div>
                  <div className="truncate text-[11px] text-neutral-700">
                    {theme.collection?.label ?? SOURCE_TAG[source]}
                    {' · '}
                    {modes.length === 2 ? 'Light and dark' : modes[0] === 'light' ? 'Light' : 'Dark'}
                    {inUse.length > 0 && ` · In use (${inUse.join(', ')})`}
                  </div>
                </div>
              </div>
              <ThemeWireframe colors={colors} />
              <div className="flex flex-wrap gap-1">
                <CardButton label={`Use ${theme.label}`} onClick={() => putThemeOn(theme.id)}>
                  Use
                </CardButton>
                {source === 'custom' || source === 'published' ? (
                  <CardButton label={`Edit ${theme.label}`} onClick={() => editTheme(theme.id)}>
                    Edit
                  </CardButton>
                ) : (
                  // A built-in stays as it ships: Edit opens the editor on a copy of it, yours to change.
                  <CardButton
                    label={`Edit ${theme.label}`}
                    title="Opens the editor on your own copy; the built-in theme stays as it is"
                    onClick={() => duplicateTheme(theme.id)}
                  >
                    Edit
                  </CardButton>
                )}
                <CardButton label={`Duplicate ${theme.label}`} onClick={() => duplicateTheme(theme.id)}>
                  Duplicate
                </CardButton>
                {theme.id !== STANDARD_THEME_ID && (
                  <CardButton label={`Export ${theme.label}`} onClick={() => exportTheme(theme)}>
                    Export
                  </CardButton>
                )}
                {source === 'published' && (
                  <CardButton
                    label={`Set ${theme.label} for every browser`}
                    title="Every browser on this machine switches to it once; each can pick another after"
                    onClick={() => environment.mutate({ theme_id: theme.id })}
                  >
                    {server.data?.defaults.theme === theme.id ? 'Every browser ✓' : 'Every browser'}
                  </CardButton>
                )}
                {removable && (
                  <CardButton
                    label={`Remove ${theme.label}`}
                    onClick={() => {
                      if (source === 'custom') removeCustomThemes([theme.id]);
                      else unpublish.mutate(theme.id);
                    }}
                  >
                    Remove
                  </CardButton>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {importing && (
        <ImportDialog
          onClose={(message) => {
            setImporting(false);
            if (message) setNotice(message);
          }}
        />
      )}
    </Section>
  );
}

function CardButton({
  label,
  title,
  onClick,
  children,
}: {
  label: string;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button variant="plain" aria-label={label} title={title ?? label} className="px-2 py-1 text-xs" onClick={onClick}>
      {children}
    </Button>
  );
}

/** Saves imported themes; one whose id a Custom theme has either replaces it or is kept beside it under a new name. */
function saveImported(themes: readonly ThemeDefinition[], onConflict: 'update' | 'keep-both'): number {
  let saved = 0;
  for (const theme of themes) {
    const installed = withInstalledThemeId(theme, useThemes.getState().custom);
    const source = themeSource(installed.id);
    const taken = (source === 'custom' || source === 'published') && allThemesHave(installed.id);
    let next = installed;
    if (taken && onConflict === 'keep-both') {
      const id = freeThemeId(installed.id);
      const suffix = id.slice(installed.id.length).replace('-', ' ');
      try {
        next = { ...renameTheme(installed, `${installed.label}${suffix}`.slice(0, 48)), id };
      } catch {
        next = { ...installed, id };
      }
    }
    if (saveCustomTheme(next)) saved++;
  }
  return saved;
}

const allThemesHave = (id: string) => allThemes().some((theme) => theme.id === id);

/** Reads pasted text or picked files as themes: Ops Console and t3code theme files, or VS Code colour themes. */
export function readThemeSources(sources: readonly { text: string; name?: string }[]): {
  themes: ThemeDefinition[];
  errors: string[];
} {
  const parsed: { theme: ThemeDefinition; sourceName?: string }[] = [];
  const errors: string[] = [];
  for (const source of sources) {
    try {
      parsed.push({ theme: parseThemeImport(source.text), sourceName: source.name });
    } catch (error) {
      errors.push(`${source.name ? `${source.name}: ` : ''}${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const named = resolveThemeLabelCollisions(parsed);
  return { themes: [...pairVsCodeThemes(named)], errors };
}

function ImportDialog({ onClose }: { onClose: (message?: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ themes: ThemeDefinition[]; clash: boolean; errors: string[] } | null>(null);
  const styled = pending?.themes.filter((theme) => theme.css) ?? [];

  useEffect(() => {
    const box = dialog.current;
    if (box && !box.open) box.showModal();
    return () => box?.close();
  }, []);

  const take = (sources: { text: string; name?: string }[]) => {
    const { themes, errors } = readThemeSources(sources);
    if (themes.length === 0) return setError(errors[0] ?? 'Nothing to import.');
    const clashes = themes.filter((theme) => {
      const id = withInstalledThemeId(theme, useThemes.getState().custom).id;
      const source = themeSource(id);
      return allThemesHave(id) && (source === 'custom' || source === 'published');
    });
    const clash = clashes.length > 0;
    if (clash || themes.some((theme) => theme.css)) return setPending({ themes, clash, errors });
    finish(themes, 'update', errors);
  };

  const finish = (themes: ThemeDefinition[], onConflict: 'update' | 'keep-both', errors: string[] = []) => {
    const saved = saveImported(themes, onConflict);
    onClose(
      `Imported ${saved} ${saved === 1 ? 'theme' : 'themes'}.${errors.length > 0 ? ` ${errors.length} could not be read.` : ''}`,
    );
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      data-slot="dialog"
      aria-labelledby="import-theme-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto w-[min(520px,calc(100vw-32px))] rounded-xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <div className="flex flex-col gap-3 px-5 pt-5 pb-4">
        <h2 id="import-theme-title" className="m-0 font-heading text-base">
          Import themes
        </h2>
        {pending ? (
          <>
            {styled.length > 0 && (
              <p className="m-0 text-[13px] text-neutral-700">
                {styled.map((theme) => theme.label).join(', ')} {styled.length === 1 ? 'carries' : 'carry'} Custom CSS,
                which can restyle any part of the page.
              </p>
            )}
            {pending.clash && (
              <p className="m-0 text-[13px] text-neutral-700">
                {pending.themes.length === 1 ? 'A theme with this name is' : 'Themes with these names are'} already
                here. Update them, or keep both?
              </p>
            )}
          </>
        ) : (
          <>
            <p className="m-0 text-[13px] text-neutral-700">
              Paste a theme file, or choose files: Ops Console and T3 Code theme files, and VS Code colour themes.
            </p>
            <textarea
              aria-label="Theme file"
              value={text}
              rows={8}
              spellCheck={false}
              placeholder={'{ "version": 1, "name": "My theme", "appearance": "dark", "colors": { … } }'}
              onChange={(event) => setText(event.target.value)}
              className="resize-y rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400"
            />
            <input
              ref={files}
              type="file"
              hidden
              multiple
              aria-label="Theme files"
              accept=".json,.jsonc,application/json"
              onChange={async (event) => {
                const picked = [...(event.target.files ?? [])];
                event.target.value = '';
                if (picked.length === 0) return;
                take(await Promise.all(picked.map(async (one) => ({ text: await one.text(), name: one.name }))));
              }}
            />
          </>
        )}
        {error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {error}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-line bg-surface/40 px-5 py-3">
        <Button className="px-3 py-1.5 text-xs" onClick={() => onClose()}>
          Cancel
        </Button>
        {pending ? (
          <>
            {pending.clash && (
              <Button
                className="px-3 py-1.5 text-xs"
                onClick={() => finish(pending.themes, 'keep-both', pending.errors)}
              >
                Keep both
              </Button>
            )}
            <Button
              variant="primary"
              className="px-3 py-1.5 text-xs"
              onClick={() => finish(pending.themes, 'update', pending.errors)}
            >
              {pending.clash ? 'Update' : 'Import'}
            </Button>
          </>
        ) : (
          <>
            <Button className="px-3 py-1.5 text-xs" onClick={() => files.current?.click()}>
              Choose files…
            </Button>
            <Button
              variant="primary"
              className="px-3 py-1.5 text-xs"
              disabled={text.trim() === ''}
              onClick={() => take([{ text }])}
            >
              Import
            </Button>
          </>
        )}
      </div>
    </dialog>
  );
}

const SORT_LABELS: Record<OpenVsxSort, string> = {
  downloadCount: 'Most downloaded',
  rating: 'Best rated',
  timestamp: 'Newest',
  relevance: 'Best match',
};

/** Colour themes from Open VSX: search, or the most popular; an import keeps the extension's themes as a collection. */
function OpenVsxSection() {
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<OpenVsxSort>('downloadCount');
  const [shown, setShown] = useState(false);
  const search = useOpenVsxSearch(query, sort, shown);
  const importer = useImportOpenVsx();
  const custom = useThemes((state) => state.custom);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const install = async (id: string, collectionId: string) => {
    setNotice(null);
    try {
      const files = await importer.mutateAsync(id);
      const themes = files.flatMap((file) => {
        try {
          return [parseThemeFile(file)];
        } catch {
          return [];
        }
      });
      // An update replaces the collection's themes, so one the extension dropped goes too.
      const old = custom.filter((theme) => theme.collection?.id === collectionId).map((theme) => theme.id);
      if (old.length > 0) removeCustomThemes(old.filter((one) => !themes.some((theme) => theme.id === one)));
      const saved = saveImported(themes, 'update');
      setNotice(`Imported ${saved} ${saved === 1 ? 'theme' : 'themes'} from ${id}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not import the extension.');
    }
  };

  return (
    <Section
      title="Community themes"
      sub="VS Code colour themes from Open VSX with a licence that allows converting them."
      aside={
        !shown && (
          <Button className="px-3 py-1.5 text-xs" onClick={() => setShown(true)}>
            Browse
          </Button>
        )
      }
    >
      {shown ? (
        <div className="flex flex-col gap-3 p-5">
          <div className="flex flex-wrap gap-2">
            <input
              aria-label="Search Open VSX themes"
              placeholder="Search themes"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-divider bg-card px-2.5 py-1.5 text-sm outline-none focus:border-accent-400"
            />
            <Dropdown
              label="Sort"
              value={sort}
              options={OPEN_VSX_SORTS.map((value) => ({ value, label: SORT_LABELS[value] }))}
              onChange={setSort}
            />
          </div>
          {notice && (
            <p role="status" className="m-0 text-xs text-neutral-700">
              {notice}
            </p>
          )}
          {search.isError && (
            <p role="alert" className="m-0 text-xs text-accent-700">
              Open VSX did not answer. Try again in a moment.
            </p>
          )}
          {search.isLoading && <p className="m-0 text-xs text-neutral-700">Searching…</p>}
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {search.data?.map((extension) => {
              const installed = custom.some((theme) => theme.collection?.id === extension.collection_id);
              return (
                <li
                  key={extension.id}
                  aria-label={extension.name}
                  className="flex items-center gap-3 rounded-lg border border-line px-3 py-2"
                >
                  {extension.icon_url ? (
                    <img src={extension.icon_url} alt="" className="size-8 flex-none rounded" />
                  ) : (
                    <span className="size-8 flex-none rounded bg-neutral-200" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{extension.name}</div>
                    <div className="truncate text-[11px] text-neutral-700">
                      {extension.publisher} · {extension.download_count.toLocaleString()} downloads ·{' '}
                      {extension.license}
                    </div>
                    {extension.description && (
                      <div className="truncate text-xs text-neutral-700">{extension.description}</div>
                    )}
                  </div>
                  {extension.source_url && (
                    <a
                      href={extension.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-accent-700 hover:underline"
                    >
                      View source
                    </a>
                  )}
                  <Button
                    className="px-2 py-1 text-xs"
                    disabled={importer.isPending}
                    aria-label={`${installed ? 'Update' : 'Import'} ${extension.name}`}
                    onClick={() => void install(extension.id, extension.collection_id)}
                  >
                    {installed ? 'Update' : 'Import'}
                  </Button>
                </li>
              );
            })}
          </ul>
          {search.data?.length === 0 && <p className="m-0 text-xs text-neutral-700">No themes match.</p>}
        </div>
      ) : (
        <p className="m-0 px-5 py-4 text-xs text-neutral-700">
          Browsing asks open-vsx.org for its themes. Nothing is sent but the search.
        </p>
      )}
    </Section>
  );
}
