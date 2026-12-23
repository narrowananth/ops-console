import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseServiceEnv, SERVICE_ENV_FILE, type ServiceEnv } from '@ops-console/shared';

export const serviceEnvFile = (dataDir: string) => path.join(dataDir, SERVICE_ENV_FILE);

/** The data folder's `service.env`; a missing or unreadable file sets nothing. */
export function readServiceEnv(dataDir: string): ServiceEnv {
  try {
    return parseServiceEnv(readFileSync(serviceEnvFile(dataDir), 'utf8'));
  } catch {
    return { values: {}, ignored: [] };
  }
}
