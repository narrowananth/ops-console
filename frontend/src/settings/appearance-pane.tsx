import { Section } from '../app/page';
import { type DisplaySize, type ThemeChoice, useUi } from '../app/ui-store';
import { Segmented } from '../components/ui/segmented';
import { NotifyRow } from './general-pane';

/** Settings › Appearance: the theme and how large this browser draws the console. */
export function AppearancePane() {
  return (
    <div>
      <ThemeSection />
      <DisplaySection />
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
          setting="theme"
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
          setting="display-size"
          title="Display size"
          text="Small is 80%, Medium 90% and Large 100%, as the browser's own zoom. Text, buttons and panels all scale."
        >
          <Segmented label="Display size" hideLabel value={size} onChange={setSize} options={DISPLAY_SIZES} />
        </NotifyRow>
      </Section>
    </div>
  );
}
