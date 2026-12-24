import {
  addressOrSearch,
  FILL_VIEWPORT,
  MAX_ZOOM,
  MIN_ZOOM,
  nextZoom,
  SearchEngine,
  type Tab,
  TabAction,
  VIEWPORT_PRESETS,
  type Viewport,
} from '@ops-console/shared';
import { type ReactNode, useId, useState } from 'react';
import { duration, useNow } from '../components/ui/elapsed';
import {
  CameraIcon,
  CodeIcon,
  ExternalIcon,
  PictureInPictureIcon,
  PointerIcon,
  RecordIcon,
} from '../components/ui/icons';
import { useShortcutLabel } from '../keybindings/commands';
import { latestZoom } from '../lib/queries';
import { clampSide, customViewport, isFill, presetViewport, rotateViewport, viewportLabel } from './geometry';
import { forgetVisit, suggest, useFavicons, useHistory } from './history';
import { isLoopbackUrl } from './loopback';
import { MenuButton, MenuHeading, MenuItem } from './menu-button';
import { zoomLabel } from './tab-shortcuts';
import { isBlank } from './tabs';

const ROUND =
  'flex size-7 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-sm text-neutral-700 hover:bg-neutral-200 hover:text-text disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent';
const PRESSED = 'aria-pressed:bg-neutral-200 aria-pressed:text-accent-700';

/**
 * Back, forward and reload (stop while loading), the address field, then one icon button per action: the device menu,
 * the window button, Picture in picture, Pick an element, Inspect, Screenshot, Record, Open in your browser and the cookie profile menu. With no tab, only the address
 * field works: an address makes the first tab. A tab's own window passes neither `onWindow` nor `cookies`: it has no
 * window button, and the Session's cookies stay the panel's. In a narrow row the address field shrinks to its
 * least first, and then the buttons wrap to a second row together.
 */
export function Toolbar({
  tab,
  chromeMissing,
  error,
  onAction,
  onAddress,
  onViewport,
  onZoom,
  onWindow,
  picking,
  onPick,
  inspecting,
  onInspect,
  onExternal,
  onScreenshot,
  onRecord,
  onPictureInPicture,
  cookies,
}: {
  tab: Tab | undefined;
  chromeMissing: boolean;
  /** Why the last address was refused, from the daemon. */
  error: string | null;
  onAction: (action: TabAction) => void;
  onAddress: (text: string) => void;
  onViewport: (viewport: Viewport) => void;
  onZoom: (zoom: number) => void;
  onWindow?: () => void;
  /** Pick mode is on for this tab. */
  picking: boolean;
  onPick: () => void;
  /** DevTools are docked for this tab. */
  inspecting: boolean;
  onInspect: () => void;
  onExternal: () => void;
  /** Takes the page as it is now, to mark up and send. */
  onScreenshot: () => void;
  /** Starts recording the tab, or ends it while `tab.recording` is set. */
  onRecord: () => void;
  /** Floats the tab in a picture-in-picture window; a tab's own window has none. */
  onPictureInPicture?: () => void;
  /** The cookie profile menu; a tab's own window has none, as the Session's cookies stay the panel's. */
  cookies?: ReactNode;
}) {
  const [custom, setCustom] = useState(false);
  const reloadKey = useShortcutLabel('browser.refresh');
  const resetZoomKey = useShortcutLabel('browser.resetZoom');
  const viewport = tab?.viewport;
  const blank = tab === undefined || isBlank(tab);
  return (
    <div className="@container border-b border-line">
      <div className="flex flex-wrap items-center gap-1 px-2 py-1.5">
        <button
          type="button"
          aria-label="Back"
          title="Back"
          disabled={!tab?.can_back}
          onClick={() => onAction(TabAction.Back)}
          className={ROUND}
        >
          ←
        </button>
        <button
          type="button"
          aria-label="Forward"
          title="Forward"
          disabled={!tab?.can_forward}
          onClick={() => onAction(TabAction.Forward)}
          className={ROUND}
        >
          →
        </button>
        {tab?.loading ? (
          <button
            type="button"
            aria-label="Stop"
            title="Stop loading"
            onClick={() => onAction(TabAction.Stop)}
            className={ROUND}
          >
            ×
          </button>
        ) : (
          <button
            type="button"
            aria-label="Reload"
            title={reloadKey ? `Reload (${reloadKey})` : 'Reload'}
            disabled={blank}
            onClick={() => onAction(TabAction.Reload)}
            className={ROUND}
          >
            ↻
          </button>
        )}
        <AddressField
          // A tab's own draft: another tab starts from its address.
          key={tab?.id ?? 'none'}
          address={tab?.url ?? ''}
          disabled={chromeMissing}
          placeholder={chromeMissing ? 'Google Chrome is needed' : 'Type an address or pick a server'}
          invalid={error !== null}
          focus={blank}
          onSubmit={onAddress}
        />
        <div className="ml-auto flex flex-none items-center gap-1">
          {tab !== undefined && Math.abs(tab.zoom - 1) > 0.001 && (
            <button
              type="button"
              aria-label={`Zoom ${zoomLabel(tab.zoom)}: reset to 100%`}
              title={resetZoomKey ? `Reset the zoom to 100% (${resetZoomKey})` : 'Reset the zoom to 100%'}
              onClick={() => onZoom(1)}
              className="flex-none cursor-pointer rounded-full border border-line bg-card px-2 py-0.5 font-mono text-[11px] text-neutral-700 hover:bg-neutral-200 hover:text-text"
            >
              {zoomLabel(tab.zoom)}
            </button>
          )}
          <MenuButton
            label="Device"
            title="Page size and zoom: the panel's own size, or a phone, tablet or desktop"
            disabled={tab === undefined}
            width="w-60"
            menuChildren={(close) => (
              <DeviceMenu
                zoom={tab?.zoom ?? 1}
                onZoom={onZoom}
                onStep={(direction) => tab && onZoom(nextZoom(latestZoom(tab), direction))}
                viewport={viewport}
                custom={custom}
                setCustom={setCustom}
                onPick={(next) => {
                  close();
                  setCustom(false);
                  onViewport(next);
                }}
              />
            )}
          >
            <span aria-hidden className="text-neutral-600">
              ▭
            </span>
            <span className="hidden max-w-28 truncate @xl:inline">{viewport ? viewportLabel(viewport) : 'Fill'}</span>
            <span aria-hidden className="text-neutral-600">
              ▾
            </span>
          </MenuButton>
          {onWindow && (
            <button
              type="button"
              aria-label="Open in a window"
              title="Open this tab in a window of its own"
              disabled={tab === undefined}
              onClick={onWindow}
              className={ROUND}
            >
              ⛶
            </button>
          )}
          {onPictureInPicture && (
            <button
              type="button"
              aria-label="Picture in picture"
              title="Float this tab over every window"
              disabled={blank}
              onClick={onPictureInPicture}
              className={ROUND}
            >
              <PictureInPictureIcon />
            </button>
          )}
          <button
            type="button"
            aria-label="Pick an element"
            aria-pressed={picking}
            title={picking ? 'Stop picking (Esc)' : 'Pick an element on the page and add it to your message'}
            disabled={blank}
            onClick={onPick}
            className={`${ROUND} ${PRESSED}`}
          >
            <PointerIcon solid={picking} />
          </button>
          <button
            type="button"
            aria-label="Inspect"
            aria-pressed={inspecting}
            title={inspecting ? 'Close DevTools' : "Inspect this page with Chrome's DevTools"}
            disabled={blank}
            onClick={onInspect}
            className={`${ROUND} ${PRESSED}`}
          >
            <CodeIcon />
          </button>
          <button
            type="button"
            aria-label="Screenshot"
            title="Take a screenshot to mark up and add to your message"
            disabled={blank}
            onClick={onScreenshot}
            className={ROUND}
          >
            <CameraIcon />
          </button>
          <RecordButton recording={tab?.recording ?? null} disabled={blank && !tab?.recording} onRecord={onRecord} />
          <button
            type="button"
            aria-label="Open in your browser"
            title="Open in your browser"
            disabled={blank}
            onClick={onExternal}
            className={ROUND}
          >
            <ExternalIcon />
          </button>
          {cookies}
        </div>
      </div>
      {error !== null && (
        <p role="alert" className="m-0 px-3.5 pb-1.5 text-xs text-accent-700">
          {error}
        </p>
      )}
      {tab?.loading && <div aria-hidden className="h-0.5 animate-pulse bg-accent" />}
    </div>
  );
}

/** Record, and while it records, Stop with the time so far. */
function RecordButton({
  recording,
  disabled,
  onRecord,
}: {
  recording: { started_at: string } | null;
  disabled: boolean;
  onRecord: () => void;
}) {
  const now = useNow(recording !== null);
  if (recording === null)
    return (
      <button
        type="button"
        aria-label="Record"
        title="Record this tab to a video in the Output files"
        disabled={disabled}
        onClick={onRecord}
        className={ROUND}
      >
        <RecordIcon />
      </button>
    );
  return (
    <button
      type="button"
      aria-label="Stop recording"
      title="Stop recording and keep the video in the Output files"
      onClick={onRecord}
      className="flex flex-none cursor-pointer items-center gap-1.5 rounded-full border border-accent-400 bg-card px-2 py-0.5 font-mono text-[11px] text-accent-700 hover:bg-neutral-200"
    >
      <span aria-hidden className="size-2 animate-pulse rounded-full bg-accent" />
      {duration(now - Date.parse(recording.started_at))}
    </button>
  );
}

function AddressField({
  address,
  placeholder,
  disabled,
  invalid,
  focus,
  onSubmit,
}: {
  address: string;
  placeholder: string;
  disabled: boolean;
  invalid: boolean;
  focus: boolean;
  onSubmit: (text: string) => void;
}) {
  // What the operator is typing; null while the field shows the page's own address.
  const [draft, setDraft] = useState<string | null>(null);
  // The suggestion the arrow keys are on; -1 is the text as typed.
  const [cursor, setCursor] = useState(-1);
  const [open, setOpen] = useState(false);
  const history = useHistory();
  const favicon = useFavicons();
  const list = useId();
  const typed = draft ?? '';
  const suggestions = open && draft !== null ? suggest(history, typed).filter((entry) => entry.url !== address) : [];
  const search = draft !== null && typed.trim() !== '' && looksLikeSearch(typed);
  const rows = suggestions.length + (search ? 1 : 0);
  const shown = open && rows > 0;
  const go = (text: string) => {
    setDraft(null);
    setOpen(false);
    setCursor(-1);
    onSubmit(text);
  };
  return (
    <form
      className="relative min-w-32 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        const picked = cursor >= 0 ? suggestions[cursor] : undefined;
        const text = (picked?.url ?? draft ?? address).trim();
        if (text === '') return;
        go(text);
      }}
    >
      {!disabled && (
        <span
          aria-hidden
          className={`absolute top-1/2 left-3 size-2 -translate-y-1/2 rounded-full ${isLoopbackUrl(address) ? 'bg-ok' : 'bg-neutral-400'}`}
        />
      )}
      <input
        type="text"
        role="combobox"
        aria-label="Address"
        aria-invalid={invalid}
        aria-expanded={shown}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={shown && cursor >= 0 ? `${list}-${cursor}` : undefined}
        spellCheck={false}
        autoComplete="off"
        disabled={disabled}
        placeholder={placeholder}
        value={cursor >= 0 && suggestions[cursor] ? suggestions[cursor].url : (draft ?? address)}
        // biome-ignore lint/a11y/noAutofocus: a blank tab opens to be typed in
        autoFocus={focus}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setDraft(event.target.value);
          setCursor(-1);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (draft === null) setDraft(address);
            setOpen(true);
            event.preventDefault();
            const count = suggestions.length;
            if (count === 0) return;
            const step = event.key === 'ArrowDown' ? 1 : -1;
            // Round the ends through the text as typed.
            setCursor((now) => ((now + 1 + step + count + 1) % (count + 1)) - 1);
          } else if (event.key === 'Escape' && (shown || draft !== null)) {
            event.preventDefault();
            event.stopPropagation();
            if (shown) setOpen(false);
            else setDraft(null);
            setCursor(-1);
          } else if (event.key === 'Delete' && event.shiftKey && cursor >= 0 && suggestions[cursor]) {
            // Chrome's Shift+Delete: the highlighted page leaves the history.
            event.preventDefault();
            forgetVisit(suggestions[cursor].url);
            setCursor((now) => Math.min(now, suggestions.length - 2));
          }
        }}
        onBlur={() => {
          setDraft(null);
          setOpen(false);
          setCursor(-1);
        }}
        className={`w-full min-w-0 rounded-full border bg-surface py-1 pr-3 font-mono text-xs text-text outline-none focus:border-accent-400 disabled:opacity-60 ${disabled ? 'pl-3' : 'pl-7'} ${invalid ? 'border-accent-400' : 'border-line'}`}
      />
      {shown && (
        <div
          id={list}
          role="listbox"
          aria-label="Suggestions"
          className="absolute top-full right-0 left-0 z-40 mt-1 max-h-80 overflow-auto rounded-xl border border-line bg-popover py-1 shadow-lg"
        >
          {suggestions.map((entry, index) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the field keeps the focus; its arrow keys and Enter choose
            <div
              key={entry.url}
              id={`${list}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === cursor}
              title={entry.url}
              // The field keeps the focus: a blur would close the list before the click lands.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => go(entry.url)}
              onMouseEnter={() => setCursor(index)}
              className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs ${index === cursor ? 'bg-neutral-200' : ''}`}
            >
              <SuggestionIcon src={favicon(entry.url)} />
              <span className="min-w-0 flex-none truncate font-mono text-[11px] text-text">
                {bareAddress(entry.url)}
              </span>
              {entry.title && <span className="min-w-0 flex-1 truncate text-neutral-600">— {entry.title}</span>}
            </div>
          ))}
          {search && (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the field keeps the focus; Enter on it searches
            <div
              role="option"
              tabIndex={-1}
              aria-selected={false}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => go(typed.trim())}
              className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs hover:bg-neutral-200"
            >
              <span aria-hidden className="w-3.5 flex-none text-center text-neutral-600">
                ⌕
              </span>
              <span className="min-w-0 truncate">
                Search for <b className="font-semibold">{typed.trim()}</b>
              </span>
            </div>
          )}
        </div>
      )}
    </form>
  );
}

/** Text the address field sends to the search engine instead of opening it: words with a space, or one word with no dot, colon or slash. */
const looksLikeSearch = (text: string) => addressOrSearch(text, SEARCH_PROBE) !== text.trim();
const SEARCH_PROBE = { search_engine: SearchEngine.Google };

const bareAddress = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

function SuggestionIcon({ src }: { src: string | null }) {
  const [broken, setBroken] = useState(false);
  if (src === null || broken) return <span aria-hidden className="size-3.5 flex-none rounded-sm bg-neutral-300" />;
  return (
    <img
      src={src}
      alt=""
      width={14}
      height={14}
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="size-3.5 flex-none rounded-sm"
    />
  );
}

function DeviceMenu({
  zoom,
  onZoom,
  onStep,
  viewport,
  custom,
  setCustom,
  onPick,
}: {
  zoom: number;
  onZoom: (zoom: number) => void;
  onStep: (direction: 1 | -1) => void;
  viewport: Viewport | undefined;
  custom: boolean;
  setCustom: (custom: boolean) => void;
  onPick: (viewport: Viewport) => void;
}) {
  const fill = viewport === undefined || isFill(viewport);
  const [width, setWidth] = useState(String(viewport?.width ?? 390));
  const [height, setHeight] = useState(String(viewport?.height ?? 844));
  const isCustom = !fill && viewport?.preset === null;
  return (
    <>
      <MenuHeading>Device</MenuHeading>
      <MenuItem selected={fill} onClick={() => onPick(FILL_VIEWPORT)}>
        Fill
      </MenuItem>
      {VIEWPORT_PRESETS.map((preset) => (
        <MenuItem
          key={preset.id}
          selected={viewport?.preset === preset.id}
          hint={`${preset.width}×${preset.height}`}
          onClick={() => onPick(presetViewport(preset.id))}
        >
          {preset.label}
        </MenuItem>
      ))}
      <MenuItem selected={isCustom} onClick={() => setCustom(!custom)}>
        Custom size…
      </MenuItem>
      {custom && (
        <form
          className="flex items-center gap-1.5 px-2.5 py-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const w = Number(width);
            const h = Number(height);
            if (Number.isFinite(w) && Number.isFinite(h)) onPick(customViewport(clampSide(w), clampSide(h)));
          }}
        >
          <SizeField label="Width" value={width} onChange={setWidth} />
          <span aria-hidden className="text-neutral-600">
            ×
          </span>
          <SizeField label="Height" value={height} onChange={setHeight} />
          <button
            type="submit"
            className="ml-auto cursor-pointer rounded-md border border-divider bg-card px-2.5 py-1 text-xs font-semibold shadow-sm hover:bg-neutral-200"
          >
            Set
          </button>
        </form>
      )}
      <MenuItem
        selected={!fill && viewport?.rotated === true}
        disabled={fill}
        title={fill ? 'Pick a device first' : 'Turn the device on its side'}
        onClick={() => viewport && onPick(rotateViewport(viewport))}
      >
        Rotate
      </MenuItem>
      <MenuHeading>Zoom</MenuHeading>
      <ZoomRow zoom={zoom} onZoom={onZoom} onStep={onStep} />
    </>
  );
}

/** Zoom out, the zoom (a click puts it back to 100%) and zoom in, as Chrome's menu has them. */
function ZoomRow({
  zoom,
  onZoom,
  onStep,
}: {
  zoom: number;
  onZoom: (zoom: number) => void;
  onStep: (direction: 1 | -1) => void;
}) {
  const outKey = useShortcutLabel('browser.zoomOut');
  const inKey = useShortcutLabel('browser.zoomIn');
  const step =
    'flex size-7 cursor-pointer items-center justify-center rounded-md border border-divider bg-card p-0 text-sm hover:bg-neutral-200 disabled:cursor-default disabled:opacity-40';
  return (
    <div className="flex items-center gap-1.5 px-2.5 py-1.5">
      <button
        type="button"
        role="menuitem"
        aria-label="Zoom out"
        title={outKey ? `Zoom out (${outKey})` : 'Zoom out'}
        disabled={zoom <= MIN_ZOOM + 0.001}
        onClick={() => onStep(-1)}
        className={step}
      >
        −
      </button>
      <button
        type="button"
        role="menuitem"
        aria-label={`Zoom ${zoomLabel(zoom)}: reset to 100%`}
        title="Reset to 100%"
        onClick={() => onZoom(1)}
        className="min-w-14 flex-1 cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 font-mono text-xs hover:bg-neutral-200"
      >
        {zoomLabel(zoom)}
      </button>
      <button
        type="button"
        role="menuitem"
        aria-label="Zoom in"
        title={inKey ? `Zoom in (${inKey})` : 'Zoom in'}
        disabled={zoom >= MAX_ZOOM - 0.001}
        onClick={() => onStep(1)}
        className={step}
      >
        +
      </button>
    </div>
  );
}

function SizeField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <input
      type="number"
      aria-label={label}
      min={240}
      max={3840}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="w-16 rounded-md border border-divider bg-bg px-2 py-1 font-mono text-xs text-text outline-none focus:border-accent-400"
    />
  );
}
