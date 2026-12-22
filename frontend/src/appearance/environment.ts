import { type EnvironmentStage, environmentStage } from '@ops-console/shared';
import { useHealth } from '../lib/queries';

/** Whether the console the page talks to is a dev build or a nightly, which the sidebar marks; null for a release. */
export function useEnvironmentStage(): EnvironmentStage | null {
  const version = useHealth().data?.data.version;
  return environmentStage(version, import.meta.env.DEV);
}
