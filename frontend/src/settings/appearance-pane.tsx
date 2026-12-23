import { Section } from '../app/page';
import { type DisplaySize, useUi } from '../app/ui-store';
import { Segmented } from '../components/ui/segmented';
import { FontsSection, LookSection, SessionViewSection } from './appearance-controls';
import { NotifyRow } from './general-pane';
import { SessionRowLayoutSection } from './session-row-layout-editor';
import { ThemesSection } from './themes-section';

/**
 * Settings › Appearance: the mode and themes, the look, the Session view, fonts, Session rows and how large this browser draws the
 * console. This browser keeps every one of them.
 */
export function AppearancePane() {
  return (
    <div>
      <ThemesSection />
      <LookSection />
      <SessionViewSection />
      <FontsSection />
      <SessionRowLayoutSection />
      <DisplaySection />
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
