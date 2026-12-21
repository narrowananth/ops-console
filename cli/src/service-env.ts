import { readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseServiceEnv, SERVICE_ENV_FILE, type ServiceEnv, upsertServiceEnv } from '@ops-console/shared';

export const serviceEnvFile = (dataDir: string) => path.join(dataDir, SERVICE_ENV_FILE);

/** The data folder's `service.env`; a missing or unreadable file sets nothing. */
export function readServiceEnv(dataDir: string): ServiceEnv {
  try {
    return parseServiceEnv(readFileSync(serviceEnvFile(dataDir), 'utf8'));
  } catch {
    return { values: {}, ignored: [] };
  }
}

/** Sets one key in `service.env`, making the file when missing. Returns the text before, null when there was none. */
export async function setServiceEnv(dataDir: string, key: string, value: string): Promise<string | null> {
  const file = serviceEnvFile(dataDir);
  const before = await readFile(file, 'utf8').catch(() => null);
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, upsertServiceEnv(before ?? '', key, value));
  return before;
}

/** Puts `service.env` back as it was before `setServiceEnv`. */
export async function restoreServiceEnv(dataDir: string, before: string | null): Promise<void> {
  const file = serviceEnvFile(dataDir);
  if (before === null) await rm(file, { force: true });
  else await writeFile(file, before);
}
