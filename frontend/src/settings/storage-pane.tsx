import { PrivacyPane } from '../privacy/privacy-pane';
import { MaintenanceSection } from './maintenance-section';

/**
 * Settings › Storage & privacy, data only: what the console keeps on this machine, each kind with its ways to delete it
 * now or by itself, the cleanup rules' log retention and Delete now, and the database file.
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
