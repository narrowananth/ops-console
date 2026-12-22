import { Link } from 'react-router-dom';
import { Section } from '../app/page';
import { AboutDesktop, AboutDesktopElsewhere } from './about-desktop';
import { AboutUpdates, Row } from './about-updates';
import { settingsTabPath } from './tabs';

/** The site's privacy policy, built from `PRIVACY.md`. */
export const PRIVACY_URL = 'https://opsconsole.org/privacy/';

const linkClass = 'rounded-md border border-line px-3 py-1.25 text-xs font-semibold no-underline hover:bg-surface';

/**
 * Settings › About: the console's version and Update track, Update everything, in the Desktop app its own version and
 * Add to PATH, and the Legal links: the privacy policy, open-source licenses and Welcome.
 */
export function AboutPane() {
  return (
    <div className="flex max-w-[760px] flex-col gap-6">
      <AboutUpdates />
      <AboutDesktop />
      <AboutDesktopElsewhere />
      <Section
        title="Legal and setup"
        sub="What the console keeps, the open-source code it ships, and first-run setup."
      >
        <div className="divide-y divide-line rounded-lg border border-line bg-card">
          <Row title="Privacy policy" text="What Ops Console keeps on this machine and what it never sends.">
            <a className={linkClass} href={PRIVACY_URL} target="_blank" rel="noreferrer">
              Open
            </a>
          </Row>
          <Row title="Open-source licenses" text="The packages Ops Console ships and their license notices.">
            <Link className={linkClass} to={settingsTabPath('licenses')}>
              View
            </Link>
          </Row>
          <Row title="Welcome" text="Set up agents, find your Repos and import what you had before.">
            <Link className={linkClass} to="/welcome">
              Reopen Welcome
            </Link>
          </Row>
        </div>
      </Section>
    </div>
  );
}
