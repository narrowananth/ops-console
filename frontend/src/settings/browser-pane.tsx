import {
  type BrowserProfile,
  type BrowserSetting,
  FILL_VIEWPORT,
  INCOGNITO_PROFILE,
  LinkTarget,
  MAX_BROWSER_PROFILES,
  PageAppearance,
  RECORDING_FRAME_RATES,
  SESSION_PROFILE,
  SearchEngine,
  VIEWPORT_PRESETS,
  ZOOM_STEPS,
} from '@ops-console/shared';
import { type ReactNode, useRef, useState } from 'react';
import { Section } from '../app/page';
import { presetViewport } from '../browser/geometry';
import { profileName } from '../browser/profile-menu';
import { zoomLabel } from '../browser/tab-shortcuts';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import {
  useBrowserProfiles,
  useBrowserSetting,
  useClearProfile,
  useCookieSources,
  useCreateProfile,
  useImportCookies,
  usePatchBrowserSetting,
  useRemoveProfile,
  useRenameProfile,
} from '../lib/browser-queries';

const FIELD =
  'rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400 disabled:opacity-50';

function Row({ title, text, children }: { title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

const ENGINES: { value: SearchEngine; label: string }[] = [
  { value: SearchEngine.DuckDuckGo, label: 'DuckDuckGo' },
  { value: SearchEngine.Google, label: 'Google' },
  { value: SearchEngine.Bing, label: 'Bing' },
  { value: SearchEngine.Kagi, label: 'Kagi' },
  { value: SearchEngine.Custom, label: 'Custom' },
];

const FILL = 'fill';
const CUSTOM = 'custom';

/**
 * Settings › Browser (t3code's Browser settings): the agent's browser tools, where conversation links open, the address
 * field's search engine, what a new tab starts with, the mini player, recording, cookie profiles and the Preview tunnel.
 * Every row is a daemon setting, so it holds in every browser and on Paired devices.
 */
export function BrowserPane() {
  const setting = useBrowserSetting();
  const patch = usePatchBrowserSetting();
  if (setting.isPending) return <Empty>Reading the browser settings…</Empty>;
  if (setting.isError) return <Empty>Could not read the browser settings: {setting.error.message}</Empty>;
  const now = setting.data;
  const save = (change: Partial<BrowserSetting>) => patch.mutate({ ...now, ...change });
  const viewportChoice = now.default_viewport.preset ?? (now.default_viewport.width !== null ? CUSTOM : FILL);
  return (
    <div>
      {patch.isError && (
        <p role="alert" className="mt-0 mb-4 text-xs text-accent-700">
          Not saved: {patch.error.message}
        </p>
      )}
      <Section title="Agents and links" sub="What the agent may do in a Session's browser, and where links open.">
        <div className="divide-y divide-line">
          <Row
            title="Agent browser access"
            text="Let agents open, read and drive pages in the Session's Browser panel. Off, they have no browser tools. A Repo may set its own."
          >
            <Toggle
              label="Agent browser access"
              checked={now.agent_access}
              onChange={(on) => save({ agent_access: on })}
            />
          </Row>
          <div className="flex flex-col gap-2 px-5 py-4">
            <div className="font-semibold">Open links in</div>
            <div className="text-xs text-neutral-700">
              Where a web link in a Session's conversation opens. Cmd or Ctrl-click always opens your browser.
            </div>
            <Segmented
              label="Open links in"
              hideLabel
              value={now.open_links_in}
              onChange={(value) => save({ open_links_in: value })}
              options={[
                {
                  value: LinkTarget.Loopback,
                  label: 'Local pages in the panel',
                  title: 'Pages on this machine in the Browser panel; the rest in your browser',
                },
                { value: LinkTarget.Panel, label: 'Every link in the panel' },
                { value: LinkTarget.External, label: 'Your browser' },
              ]}
            />
          </div>
          <SearchRow setting={now} save={save} />
        </div>
      </Section>
      <Section title="New tabs" sub="What a tab starts with. The toolbar's Device menu changes one tab.">
        <div className="divide-y divide-line">
          <Row title="Page size" text="Fill takes the panel's size; a device keeps its own and shrinks to fit.">
            <Dropdown
              label="Page size"
              value={viewportChoice}
              onChange={(value) => save({ default_viewport: value === FILL ? FILL_VIEWPORT : presetViewport(value) })}
              options={[
                { value: FILL, label: 'Fill' },
                ...VIEWPORT_PRESETS.map((preset) => ({
                  value: preset.id,
                  label: preset.label,
                  description: `${preset.width}×${preset.height}`,
                })),
                ...(viewportChoice === CUSTOM
                  ? [
                      {
                        value: CUSTOM,
                        label: `${now.default_viewport.width}×${now.default_viewport.height}`,
                        disabled: true,
                      },
                    ]
                  : []),
              ]}
            />
          </Row>
          <Row title="Zoom" text="The page's zoom; Mod+= and Mod+- change it in a tab.">
            <Dropdown
              label="Zoom"
              value={String(now.default_zoom)}
              onChange={(value) => save({ default_zoom: Number(value) })}
              options={ZOOM_STEPS.map((step) => ({ value: String(step), label: zoomLabel(step) }))}
            />
          </Row>
          <Row title="Color scheme" text="The prefers-color-scheme a page sees. System leaves Chrome's own.">
            <Segmented
              label="Color scheme"
              hideLabel
              value={now.default_appearance}
              onChange={(value) => save({ default_appearance: value })}
              options={[
                { value: PageAppearance.System, label: 'System' },
                { value: PageAppearance.Light, label: 'Light' },
                { value: PageAppearance.Dark, label: 'Dark' },
              ]}
            />
          </Row>
        </div>
      </Section>
      <Section title="Watching and recording">
        <div className="divide-y divide-line">
          <Row
            title="Show the mini player"
            text="While the agent drives a tab and the Browser panel is closed, show the page in the corner of the conversation."
          >
            <Toggle
              label="Show the mini player"
              checked={now.auto_mini_player}
              onChange={(on) => save({ auto_mini_player: on })}
            />
          </Row>
          <Row title="Recording frame rate" text="Frames a second in a tab's recording. More is smoother and larger.">
            <Dropdown
              label="Recording frame rate"
              value={String(now.recording_fps)}
              onChange={(value) => save({ recording_fps: Number(value) })}
              options={RECORDING_FRAME_RATES.map((rate) => ({ value: String(rate), label: `${rate} fps` }))}
            />
          </Row>
          <Row
            title="Show clicks and keys in recordings"
            text="Mark where the operator and the agent click, and what they type."
          >
            <Toggle
              label="Show clicks and keys in recordings"
              checked={now.recording_show_input}
              onChange={(on) => save({ recording_show_input: on })}
            />
          </Row>
        </div>
      </Section>
      <ProfilesSection setting={now} save={save} />
      <Section title="Preview tunnel">
        <Row
          title="Open local servers from a Paired device"
          text="A Paired device's Desktop app opens this machine's local servers through the console, as if they ran there. Off, it sees only the streamed page."
        >
          <Toggle
            label="Open local servers from a Paired device"
            checked={now.preview_tunnel}
            onChange={(on) => save({ preview_tunnel: on })}
          />
        </Row>
      </Section>
    </div>
  );
}

/** The search engine for words typed in the address field, and the address of a custom one. */
function SearchRow({ setting, save }: { setting: BrowserSetting; save: (change: Partial<BrowserSetting>) => void }) {
  const [draft, setDraft] = useState(setting.custom_search_url);
  const valid = draft === '' || (/^https?:\/\//.test(draft) && draft.includes('%s'));
  const custom = setting.search_engine === SearchEngine.Custom;
  return (
    <div className="flex flex-col gap-2 px-5 py-4">
      <div className="flex flex-wrap items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Search engine</div>
          <div className="text-xs text-neutral-700">Words typed in the address field search with it.</div>
        </div>
        <Dropdown
          label="Search engine"
          value={setting.search_engine}
          onChange={(value) => save({ search_engine: value })}
          options={ENGINES}
        />
      </div>
      {custom && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) save({ custom_search_url: draft });
          }}
        >
          <input
            aria-label="Custom search address"
            aria-invalid={!valid}
            placeholder="https://search.example.com/?q=%s"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => valid && draft !== setting.custom_search_url && save({ custom_search_url: draft })}
            className={`${FIELD} min-w-72 flex-1 font-mono`}
          />
          <span className={`text-xs ${valid ? 'text-neutral-700' : 'text-accent-700'}`}>
            {valid ? '%s is where the words go.' : 'An http or https address with %s where the words go.'}
          </span>
        </form>
      )}
    </div>
  );
}

/** What a profile row asked for, waiting on its dialog. */
type ProfileAsk = { kind: 'remove' | 'clear' | 'import'; profile: BrowserProfile };

/** The named cookie profiles: the one new Sessions start with, and each profile's rename, import, clear and delete. */
function ProfilesSection({
  setting,
  save,
}: {
  setting: BrowserSetting;
  save: (change: Partial<BrowserSetting>) => void;
}) {
  const profiles = useBrowserProfiles();
  const create = useCreateProfile();
  const [name, setName] = useState('');
  const [asked, setAsked] = useState<ProfileAsk | null>(null);
  const list = profiles.data ?? [];
  const full = list.length >= MAX_BROWSER_PROFILES;
  return (
    <Section
      title="Cookie profiles"
      sub="A named cookie jar Sessions may share, so a sign-in made in one holds in the others. A Session picks its jar from the toolbar's person button."
    >
      <div className="divide-y divide-line">
        <Row title="New Sessions use" text="The cookie jar a new Session's browser starts with.">
          <Dropdown
            label="New Sessions use"
            value={setting.default_profile}
            onChange={(value) => save({ default_profile: value })}
            options={[
              {
                value: SESSION_PROFILE,
                label: profileName(SESSION_PROFILE, list),
                description: 'Each Session its own',
              },
              { value: INCOGNITO_PROFILE, label: 'Incognito', description: 'Nothing kept after Chrome closes' },
              ...list.map((profile) => ({ value: profile.id, label: profile.name, group: 'Profiles' })),
            ]}
          />
        </Row>
        {profiles.isError && (
          <p role="alert" className="m-0 px-5 py-3 text-xs text-accent-700">
            Could not read the profiles: {profiles.error.message}
          </p>
        )}
        {list.map((profile) => (
          <ProfileRow key={profile.id} profile={profile} onAsk={(kind) => setAsked({ kind, profile })} />
        ))}
        <form
          className="flex flex-wrap items-center gap-2 px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            const typed = name.trim();
            if (typed !== '') create.mutate(typed, { onSuccess: () => setName('') });
          }}
        >
          <input
            aria-label="New profile name"
            placeholder="Work, Staging…"
            maxLength={60}
            value={name}
            disabled={full}
            onChange={(event) => setName(event.target.value)}
            className={`${FIELD} min-w-48`}
          />
          <Button type="submit" className="px-3 py-1 text-xs" disabled={full || create.isPending || name.trim() === ''}>
            Add profile
          </Button>
          {full && <span className="text-xs text-neutral-700">{MAX_BROWSER_PROFILES} profiles is the most.</span>}
          {create.isError && (
            <span role="alert" className="text-xs text-accent-700">
              {create.error.message}
            </span>
          )}
        </form>
      </div>
      {asked?.kind === 'remove' && <RemoveDialog profile={asked.profile} onDone={() => setAsked(null)} />}
      {asked?.kind === 'clear' && <ClearDialog profile={asked.profile} onDone={() => setAsked(null)} />}
      {asked?.kind === 'import' && <ImportDialog profile={asked.profile} onDone={() => setAsked(null)} />}
    </Section>
  );
}

function ProfileRow({ profile, onAsk }: { profile: BrowserProfile; onAsk: (kind: ProfileAsk['kind']) => void }) {
  const rename = useRenameProfile();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const typed = draft?.trim() ?? '';
    setDraft(null);
    if (typed !== '' && typed !== profile.name) rename.mutate({ id: profile.id, name: typed });
  };
  return (
    <div className="flex flex-wrap items-center gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        {draft === null ? (
          <div className="font-semibold">{profile.name}</div>
        ) : (
          <input
            // biome-ignore lint/a11y/noAutofocus: Rename opens the field to type in
            autoFocus
            aria-label={`Rename ${profile.name}`}
            value={draft}
            maxLength={60}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commit();
              if (event.key === 'Escape') setDraft(null);
            }}
            className={FIELD}
          />
        )}
        <div className="text-xs text-neutral-700">
          {profile.cookies} {profile.cookies === 1 ? 'cookie' : 'cookies'} · used by {profile.sessions}{' '}
          {profile.sessions === 1 ? 'Session' : 'Sessions'}
          {rename.isError && <span className="text-accent-700"> · Not renamed: {rename.error.message}</span>}
        </div>
      </div>
      <Button variant="plain" className="px-2.5 py-1 text-xs" onClick={() => setDraft(profile.name)}>
        Rename
      </Button>
      <Button variant="plain" className="px-2.5 py-1 text-xs" onClick={() => onAsk('import')}>
        Import cookies…
      </Button>
      <Button variant="plain" className="px-2.5 py-1 text-xs" onClick={() => onAsk('clear')}>
        Clear
      </Button>
      <Button variant="plain" className="px-2.5 py-1 text-xs" onClick={() => onAsk('remove')}>
        Delete
      </Button>
    </div>
  );
}

function RemoveDialog({ profile, onDone }: { profile: BrowserProfile; onDone: () => void }) {
  const remove = useRemoveProfile();
  return (
    <ConfirmDialog
      title={`Delete ${profile.name}?`}
      action="Delete"
      pending={remove.isPending}
      error={remove.error?.message}
      onConfirm={() => remove.mutate(profile.id, { onSuccess: onDone })}
      onCancel={onDone}
    >
      Its cookies go.{' '}
      {profile.sessions > 0 ? 'The Sessions using it go back to their own cookies, and their tabs close.' : ''}
    </ConfirmDialog>
  );
}

function ClearDialog({ profile, onDone }: { profile: BrowserProfile; onDone: () => void }) {
  const clear = useClearProfile();
  return (
    <ConfirmDialog
      title={`Clear ${profile.name}'s cookies?`}
      action="Clear"
      pending={clear.isPending}
      error={clear.error?.message}
      onConfirm={() => clear.mutate(profile.id, { onSuccess: onDone })}
      onCancel={onDone}
    >
      Every site signed in with {profile.name} forgets it, in every Session that uses it.
    </ConfirmDialog>
  );
}

/**
 * Copies cookies from a browser on this machine into a profile, so its Sessions start signed in. The operator's
 * browser may ask for the Keychain password that guards its cookies.
 */
function ImportDialog({ profile, onDone }: { profile: BrowserProfile; onDone: () => void }) {
  const sources = useCookieSources(true);
  const importing = useImportCookies();
  const [source, setSource] = useState<string | null>(null);
  const [domains, setDomains] = useState('');
  const [imported, setImported] = useState<number | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const picked = source ?? sources.data?.[0]?.id ?? null;
  if (imported !== null)
    return (
      <ConfirmDialog title="Cookies imported" action="Done" dismiss="Close" onConfirm={onDone} onCancel={onDone}>
        {imported} {imported === 1 ? 'cookie' : 'cookies'} copied into {profile.name}.
      </ConfirmDialog>
    );
  return (
    <ConfirmDialog
      title={`Import cookies into ${profile.name}`}
      action="Import"
      pending={importing.isPending}
      disabled={picked === null}
      error={importing.error?.message ?? (sources.isError ? sources.error.message : null)}
      initialFocus={field}
      onConfirm={() => {
        if (picked === null) return;
        const sites = domains
          .split(/[\s,]+/)
          .map((one) => one.trim())
          .filter(Boolean);
        importing.mutate(
          { profileId: profile.id, body: { source: picked, domains: sites } },
          { onSuccess: setImported },
        );
      }}
      onCancel={onDone}
    >
      <div className="flex flex-col gap-3">
        {sources.isPending ? (
          <span>Looking for browsers on this machine…</span>
        ) : (sources.data ?? []).length === 0 ? (
          <span>No browser with cookies to import was found on this machine.</span>
        ) : (
          <Dropdown
            label="From"
            value={picked ?? ''}
            onChange={setSource}
            options={(sources.data ?? []).map((one) => ({ value: one.id, label: `${one.browser} · ${one.profile}` }))}
          />
        )}
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-semibold">Only these sites</span>
          <input
            ref={field}
            placeholder="example.com, app.example.com"
            value={domains}
            onChange={(event) => setDomains(event.target.value)}
            className={FIELD}
          />
          <span className="text-neutral-700">Empty imports every cookie. A site takes its subdomains.</span>
        </label>
      </div>
    </ConfirmDialog>
  );
}
