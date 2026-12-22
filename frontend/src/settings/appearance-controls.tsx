import {
  APPEARANCE_CONTRAST,
  type ChatWidth,
  cssFontFamily,
  DEFAULT_APPEARANCE,
  DEFAULT_FONT_STACKS,
  type EffortDisplay,
  type EnvironmentMarker,
  FONT_SIZES,
  type FontSlot,
  GLASS_OPACITY,
  type HtmlPreviewWidth,
  PANEL_ANIMATION_MS,
  slotFont,
  type Typography,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Section } from '../app/page';
import { useEnvironmentStage } from '../appearance/environment';
import { resetTypography, setAppearance, setTypography, useAppearance } from '../appearance/settings';
import { Button } from '../components/ui/button';
import { Dropdown, type DropdownOption } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import { Slider } from '../components/ui/slider';
import { Toggle } from '../components/ui/toggle';
import { NotifyRow } from './general-pane';

/** A slider with its value beside it, and a reset when it is off its default. */
function SliderRow({
  label,
  value,
  range,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  range: { min: number; max: number; step?: number; default: number };
  unit: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <Slider
        label={label}
        value={value}
        min={range.min}
        max={range.max}
        step={range.step ?? 1}
        onChange={onChange}
        className="w-40"
      />
      <span className="w-12 text-right text-xs text-neutral-700 tabular-nums">
        {value}
        {unit}
      </span>
      <Button
        variant="plain"
        className="px-2 py-1 text-xs"
        aria-label={`Reset ${label}`}
        disabled={value === range.default}
        onClick={() => onChange(range.default)}
      >
        Reset
      </Button>
    </div>
  );
}

const CHAT_WIDTH_OPTIONS: { value: ChatWidth; label: string; title: string }[] = [
  { value: 'comfortable', label: 'Comfortable', title: 'Messages up to 48rem, about 90 characters' },
  { value: 'wide', label: 'Wide', title: 'Messages up to 64rem' },
  { value: 'full', label: 'Full', title: 'Messages fill the column' },
];

const HTML_PREVIEW_OPTIONS: { value: HtmlPreviewWidth; label: string; title: string }[] = [
  { value: 'chat', label: 'Match chat', title: 'Pages stay in the message column' },
  { value: 'wide', label: 'Wide', title: 'Pages grow up to 80rem, centred on the messages' },
  { value: 'full', label: 'Full', title: "Pages fill the conversation's width" },
];

const EFFORT_DISPLAY_OPTIONS: { value: EffortDisplay; label: string; title: string }[] = [
  { value: 'word', label: 'Word', title: 'Opus High' },
  { value: 'bars', label: 'Bars', title: 'Opus and a bar for each step of effort' },
];

const MARKER_OPTIONS: { value: EnvironmentMarker; label: string; title: string }[] = [
  { value: 'band', label: 'Band', title: "A striped band behind the sidebar's name" },
  { value: 'pill', label: 'Pill', title: "A pill beside the sidebar's name" },
  { value: 'none', label: 'None', title: 'No marker' },
];

/**
 * Settings › Appearance › Session view: how wide published pages draw, how the composer shows effort, whether the
 * branch strip stays under the composer, and whether every Session shares one right-panel width.
 */
export function SessionViewSection() {
  const settings = useAppearance((state) => state.settings);
  return (
    <div id="session-view" className="mb-8 scroll-mt-6">
      <Section
        title="Session view"
        sub="How a Session's conversation, composer and right panel draw. This browser keeps them."
      >
        <NotifyRow
          title="HTML preview width"
          text="How wide a page the agent publishes may grow. Wide and Full let it pass the chat width; the messages stay centred."
        >
          <Segmented
            label="HTML preview width"
            hideLabel
            value={settings.htmlPreviewWidth}
            onChange={(htmlPreviewWidth) => setAppearance({ htmlPreviewWidth })}
            options={HTML_PREVIEW_OPTIONS}
          />
        </NotifyRow>
        <NotifyRow title="Effort display" text="How the composer's model button shows the Session's effort.">
          <Segmented
            label="Effort display"
            hideLabel
            value={settings.effortDisplay}
            onChange={(effortDisplay) => setAppearance({ effortDisplay })}
            options={EFFORT_DISPLAY_OPTIONS}
          />
        </NotifyRow>
        <NotifyRow
          title="Keep the branch strip"
          text="The strip under the composer with the Session's branch and folder shows until the first message. On: it stays after."
        >
          <Toggle
            label="Keep the branch strip"
            checked={settings.keepComposerContext}
            onChange={(keepComposerContext) => setAppearance({ keepComposerContext })}
          />
        </NotifyRow>
        <NotifyRow
          title="Shared right-panel width"
          text="On: the right panel has one width in every Session. Off: each Session keeps the width it was dragged to."
        >
          <Toggle
            label="Shared right-panel width"
            checked={settings.sharedPanelWidth}
            onChange={(sharedPanelWidth) => setAppearance({ sharedPanelWidth })}
          />
        </NotifyRow>
      </Section>
    </div>
  );
}

/** The marker row: what it would mark here, since a stable release draws none. */
function EnvironmentMarkerRow({ marker }: { marker: EnvironmentMarker }) {
  const stage = useEnvironmentStage();
  return (
    <NotifyRow
      title="Environment marker"
      text={
        stage
          ? `This console is a ${stage === 'Dev' ? 'dev build' : 'nightly'}: the sidebar marks it so you can tell it from a stable install.`
          : 'Marks a dev build or a nightly in the sidebar. This console is a stable release, so nothing shows.'
      }
    >
      <Segmented
        label="Environment marker"
        hideLabel
        value={marker}
        onChange={(environmentMarker) => setAppearance({ environmentMarker })}
        options={MARKER_OPTIONS}
      />
    </NotifyRow>
  );
}

/** Settings › Appearance › Display: contrast, glass, chat width and panel animations. */
export function LookSection() {
  const settings = useAppearance((state) => state.settings);
  const [replay, setReplay] = useState(0);
  return (
    <div id="look" className="mb-8 scroll-mt-6">
      <Section
        title="Look"
        sub="Contrast, glass, chat width, how fast panels open and the environment marker. This browser keeps them."
      >
        <NotifyRow
          title="Contrast"
          text="Below 100% softens text and lines; above sharpens them toward black or white."
        >
          <SliderRow
            label="Contrast"
            value={settings.contrast}
            range={APPEARANCE_CONTRAST}
            unit="%"
            onChange={(contrast) => setAppearance({ contrast })}
          />
        </NotifyRow>
        <NotifyRow
          title="Glass"
          text="How solid menus, popovers and dialogs are. Below 100% the page shows through them, blurred."
        >
          <SliderRow
            label="Glass"
            value={settings.glass}
            range={GLASS_OPACITY}
            unit="%"
            onChange={(glass) => setAppearance({ glass })}
          />
        </NotifyRow>
        <NotifyRow title="Chat width" text="How wide a Session's messages and composer may grow.">
          <Segmented
            label="Chat width"
            hideLabel
            value={settings.chatWidth}
            onChange={(chatWidth) => setAppearance({ chatWidth })}
            options={CHAT_WIDTH_OPTIONS}
          />
        </NotifyRow>
        <NotifyRow
          title="Panel animations"
          text="How long the sidebar, the right panel and drawers take to open and close. 0 opens them at once."
        >
          <div className="flex items-center gap-3">
            <PanelPreview key={replay} />
            <Button variant="plain" className="px-2 py-1 text-xs" onClick={() => setReplay(replay + 1)}>
              Replay
            </Button>
            <SliderRow
              label="Panel animation"
              value={settings.panelAnimationMs}
              range={PANEL_ANIMATION_MS}
              unit="ms"
              onChange={(panelAnimationMs) => {
                setAppearance({ panelAnimationMs });
                setReplay((n) => n + 1);
              }}
            />
          </div>
        </NotifyRow>
        <EnvironmentMarkerRow marker={settings.environmentMarker} />
      </Section>
    </div>
  );
}

/** A panel sliding in at the chosen speed, played again by Replay. */
function PanelPreview() {
  return (
    <span aria-hidden className="relative block h-8 w-14 overflow-hidden rounded-md border border-line bg-bg">
      <span className="absolute inset-y-0 right-0 w-1/2 animate-panel-in border-l border-line bg-card" />
    </span>
  );
}

type LocalFont = { family: string; mono: boolean };

/** Whether a family draws narrow and wide letters at one width. */
function isMonospace(family: string): boolean {
  const canvas = document.createElement('canvas').getContext('2d');
  if (!canvas) return false;
  canvas.font = `16px ${cssFontFamily(family, 'serif')}`;
  return Math.abs(canvas.measureText('iiiiiiii').width - canvas.measureText('WWWWWWWW').width) < 0.5;
}

type FontAccess = { queryLocalFonts?: () => Promise<{ family: string }[]> };

/** The fonts installed on this machine, where the browser lets a page list them (Chromium asks first). */
function useLocalFonts() {
  const [fonts, setFonts] = useState<LocalFont[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const supported = typeof (window as FontAccess).queryLocalFonts === 'function';
  const load = async () => {
    try {
      const found = (await (window as FontAccess).queryLocalFonts?.()) ?? [];
      const families = [...new Set(found.map((font) => font.family))].sort((a, b) => a.localeCompare(b));
      setFonts(families.map((family) => ({ family, mono: isMonospace(family) })));
    } catch {
      setError('The browser did not share the font list. Type a font name instead.');
    }
  };
  return { fonts, error, supported, load };
}

const SLOT_LABELS: Record<FontSlot, string> = {
  interface: 'Interface',
  prompt: 'Prompt',
  code: 'Code',
  terminal: 'Terminal',
};

const SLOT_TEXT: Record<FontSlot, string> = {
  interface: 'Menus, lists, messages and Settings.',
  prompt: 'What you type in the composer.',
  code: 'Code blocks and diffs.',
  terminal: 'Terminals.',
};

/** Settings › Appearance › Fonts: a family and size for the interface, the prompt, code and terminals. */
export function FontsSection() {
  const typography = useAppearance((state) => state.settings.typography);
  const local = useLocalFonts();
  const slots: FontSlot[] = typography.separateFonts
    ? ['interface', 'prompt', 'code', 'terminal']
    : ['interface', 'code'];
  return (
    <div id="fonts" className="mb-8 scroll-mt-6">
      <Section
        title="Fonts"
        sub="Families and sizes. A font must be installed on this machine. This browser keeps them."
        aside={
          <div className="flex gap-2">
            {local.supported && local.fonts === null && (
              <Button className="px-3 py-1.5 text-xs" onClick={() => void local.load()}>
                List installed fonts
              </Button>
            )}
            <Button
              className="px-3 py-1.5 text-xs"
              disabled={JSON.stringify(typography) === JSON.stringify(DEFAULT_APPEARANCE.typography)}
              onClick={resetTypography}
            >
              Reset fonts
            </Button>
          </div>
        }
      >
        {local.error && (
          <p role="alert" className="m-0 px-5 pt-3 text-xs text-accent-700">
            {local.error}
          </p>
        )}
        <NotifyRow
          title="Separate fonts"
          text="Off: the prompt uses the interface font and terminals the code font. On: each has its own."
        >
          <Toggle
            label="Separate fonts"
            checked={typography.separateFonts}
            onChange={(separateFonts) => setTypography({ separateFonts })}
          />
        </NotifyRow>
        {slots.map((slot) => (
          <FontRow key={slot} slot={slot} typography={typography} fonts={local.fonts} />
        ))}
        <NotifyRow
          title="Font smoothing"
          text="On: thinner, grayscale smoothing on macOS. Off: the system's own smoothing."
        >
          <Toggle
            label="Font smoothing"
            checked={typography.fontSmoothing}
            onChange={(fontSmoothing) => setTypography({ fontSmoothing })}
          />
        </NotifyRow>
        <FontPreviews typography={typography} />
      </Section>
    </div>
  );
}

function FontRow({ slot, typography, fonts }: { slot: FontSlot; typography: Typography; fonts: LocalFont[] | null }) {
  const family = typography[`${slot}Family`];
  const size = typography[`${slot}Size`];
  const mono = slot === 'code' || slot === 'terminal';
  const options: DropdownOption<string>[] = [
    { value: '', label: 'Default', description: mono ? 'JetBrains Mono' : 'The system font' },
    ...(fonts ?? []).map((font) => ({ value: font.family, label: font.family, tag: font.mono ? 'Mono' : undefined })),
  ];
  if (family && !options.some((option) => option.value === family)) options.push({ value: family, label: family });
  const label = `${SLOT_LABELS[slot]} font`;
  return (
    <NotifyRow title={label} text={SLOT_TEXT[slot]}>
      <div className="flex items-center gap-3">
        <Dropdown
          label={label}
          value={family}
          searchable
          defaultValue=""
          options={options}
          onChange={(value) => setTypography({ [`${slot}Family`]: value } as Partial<Typography>)}
          create={{
            label: (name) => `Use "${name}"`,
            describe: 'A font installed on this machine',
            onCreate: (name) => setTypography({ [`${slot}Family`]: name.trim() } as Partial<Typography>),
          }}
        />
        <Slider
          label={`${SLOT_LABELS[slot]} font size`}
          value={size}
          min={FONT_SIZES[slot].min}
          max={FONT_SIZES[slot].max}
          onChange={(value) => setTypography({ [`${slot}Size`]: value } as Partial<Typography>)}
          className="w-28"
        />
        <span className="w-10 text-right text-xs text-neutral-700 tabular-nums">{size}px</span>
      </div>
    </NotifyRow>
  );
}

function Preview({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1">
      <figcaption className="text-[11px] font-semibold text-neutral-700">{label}</figcaption>
      {children}
    </figure>
  );
}

/** Each slot's text in its font, as the page will draw it. */
function FontPreviews({ typography }: { typography: Typography }) {
  const font = (slot: FontSlot, fallback: string) => {
    const { family, size } = slotFont(typography, slot);
    return { fontFamily: cssFontFamily(family, fallback), fontSize: size };
  };
  return (
    <section aria-label="Font previews" className="grid grid-cols-2 gap-3 px-5 py-4 max-[700px]:grid-cols-1">
      <Preview label="Interface">
        <p className="m-0" style={font('interface', DEFAULT_FONT_STACKS.interface)}>
          Settle the Session once the pull request merges.
        </p>
      </Preview>
      <Preview label="Prompt">
        <p
          className="m-0 rounded-md border border-divider bg-card px-2 py-1"
          style={font('prompt', DEFAULT_FONT_STACKS.interface)}
        >
          Why does the checkout route return 502?
        </p>
      </Preview>
      <Preview label="Code">
        <pre className="m-0 rounded-md bg-code px-2 py-1 text-code-text" style={font('code', DEFAULT_FONT_STACKS.mono)}>
          {'const ok = status < 500; // 0O1lI'}
        </pre>
      </Preview>
      <Preview label="Terminal">
        <pre
          className="m-0 rounded-md bg-neutral-900 px-2 py-1 text-neutral-100"
          style={font('terminal', DEFAULT_FONT_STACKS.mono)}
        >
          {'$ pnpm check\n✓ 412 tests passed'}
        </pre>
      </Preview>
    </section>
  );
}
