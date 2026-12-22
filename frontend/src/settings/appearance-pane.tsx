import { Section } from '../app/page';
import {
  type DisplaySize,
  TERMINAL_DEFAULT,
  TERMINAL_SIZES,
  type TerminalLook,
  type ThemeChoice,
  useUi,
} from '../app/ui-store';
import { Dropdown } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import { Slider } from '../components/ui/slider';
import { NotifyRow } from './general-pane';

/** Settings › Appearance: the theme, how large this browser draws the console, and its terminals' font and colours. */
export function AppearancePane() {
  return (
    <div>
      <ThemeSection />
      <DisplaySection />
      <TerminalSection />
    </div>
  );
}

const THEMES: { value: ThemeChoice; label: string; title: string }[] = [
  { value: 'system', label: 'System', title: "Follow this machine's light or dark setting as it changes" },
  { value: 'light', label: 'Light', title: 'Always light' },
  { value: 'dark', label: 'Dark', title: 'Always dark' },
];

/** Light, dark, or the OS's. The sidebar's light/dark button sets Light or Dark too. This browser keeps the choice. */
function ThemeSection() {
  const choice = useUi((state) => state.themeChoice);
  const setChoice = useUi((state) => state.setThemeChoice);
  return (
    <div id="theme" className="mb-8 scroll-mt-6">
      <Section title="Theme" sub="Light, dark, or as this machine is set.">
        <NotifyRow
          title="Theme"
          text="System follows the machine's setting as it changes. The sidebar's light/dark button picks Light or Dark."
        >
          <Segmented label="Theme" hideLabel value={choice} onChange={setChoice} options={THEMES} />
        </NotifyRow>
      </Section>
    </div>
  );
}

const DISPLAY_SIZES: { value: DisplaySize; label: string; title: string }[] = [
  { value: 'small', label: 'Small', title: '80%, as the browser zoomed to 80%' },
  { value: 'medium', label: 'Medium', title: '90%, as the browser zoomed to 90%' },
  { value: 'large', label: 'Large', title: "100%, the browser's own size" },
];

/** How large this browser draws the console. The browser keeps the choice; Medium until one is made. */
function DisplaySection() {
  const size = useUi((state) => state.displaySize);
  const setSize = useUi((state) => state.setDisplaySize);
  return (
    <div id="display" className="mb-8 scroll-mt-6">
      <Section title="Display" sub="How large this browser draws the console.">
        <NotifyRow
          title="Display size"
          text="Small is 80%, Medium 90% and Large 100%, as the browser's own zoom. Text, buttons and panels all scale."
        >
          <Segmented label="Display size" hideLabel value={size} onChange={setSize} options={DISPLAY_SIZES} />
        </NotifyRow>
      </Section>
    </div>
  );
}

/** Monospace families offered by name; JetBrains Mono ships with the console, the rest draw when the machine has them. */
const TERMINAL_FAMILIES = [
  'JetBrains Mono',
  'SF Mono',
  'Menlo',
  'Monaco',
  'Cascadia Code',
  'Consolas',
  'Fira Code',
  'Source Code Pro',
  'Ubuntu Mono',
  'DejaVu Sans Mono',
];

const TERMINAL_THEMES: { value: TerminalLook['theme']; label: string; title: string }[] = [
  { value: 'dark', label: 'Dark', title: 'Dark whatever the console’s theme' },
  { value: 'console', label: 'Match theme', title: 'Light when the console is light, dark when it is dark' },
];

/** The font, size and colours this browser draws every terminal in: the dock's, a process's output, a split. */
function TerminalSection() {
  const look = useUi((state) => state.terminal);
  const setLook = useUi((state) => state.setTerminal);
  const families = TERMINAL_FAMILIES.includes(look.family) ? TERMINAL_FAMILIES : [...TERMINAL_FAMILIES, look.family];
  return (
    <div id="terminal" className="mb-8 scroll-mt-6">
      <Section title="Terminal" sub="The font and colours of every terminal in this browser.">
        <NotifyRow title="Font" text="Type a name to use another font installed on this machine.">
          <Dropdown
            label="Terminal font"
            value={look.family}
            defaultValue={TERMINAL_DEFAULT.family}
            searchable
            options={families.map((family) => ({ value: family, label: family }))}
            onChange={(family) => setLook({ family })}
            create={{ label: (name) => `Use ${name}`, onCreate: (family) => setLook({ family }) }}
          />
        </NotifyRow>
        <NotifyRow title="Font size" text="At the Large display size; Medium and Small draw it smaller.">
          <div className="flex items-center gap-3">
            <Slider
              label="Terminal font size"
              value={look.size}
              min={TERMINAL_SIZES.min}
              max={TERMINAL_SIZES.max}
              onChange={(size) => setLook({ size })}
              className="w-40"
            />
            <span className="w-10 font-mono text-xs text-neutral-700">{look.size}px</span>
          </div>
        </NotifyRow>
        <NotifyRow title="Colours" text="Dark always, or light and dark as the console's theme.">
          <Segmented
            label="Terminal colours"
            hideLabel
            value={look.theme}
            onChange={(theme) => setLook({ theme })}
            options={TERMINAL_THEMES}
          />
        </NotifyRow>
      </Section>
    </div>
  );
}
