import { AboutDesktop, AboutDesktopElsewhere } from './about-desktop';
import { AboutUpdates } from './about-updates';

/**
 * Settings › About: the console's version and Update track, Update everything, and in the Desktop app its own
 * version and Add to PATH.
 */
export function AboutPane() {
  return (
    <div className="flex max-w-[760px] flex-col gap-6">
      <AboutUpdates />
      <AboutDesktop />
      <AboutDesktopElsewhere />
    </div>
  );
}
