import { PrivacyPane } from '../privacy/privacy-pane';
import { MaintenanceSection } from './maintenance-section';

/**
 * Settings › Storage & privacy: what the console keeps on this machine and every way to clean it up, by hand or by
 * itself, then Maintenance: background activity, keep awake, the database file, log retention and Delete now.
 */
export function StoragePane() {
  return (
    <div>
      <div id="privacy" className="mb-8 scroll-mt-6">
        <PrivacyPane />
      </div>
      <MaintenanceSection />
    </div>
  );
}
