import { z } from 'zod';
import { connectionTypeSchema } from './connection-catalog';

/** Where the console found a database on this Mac: in a Docker container, or a server installed on the Mac itself. */
export enum FoundSource {
  Docker = 'docker',
  Installed = 'installed',
}

/**
 * A database the console found on this Mac that is not a Connection yet. Host and port are what Claude would reach it
 * at; a login is never found, so the operator gives it when adding. `key` is stable across scans, so an Ignore sticks.
 */
const foundDatabaseSchema = z.object({
  key: z.string(),
  type: connectionTypeSchema,
  /** A name to offer for the Connection: the container's name, or the kind and port. */
  name: z.string(),
  host: z.string(),
  port: z.number().int(),
  source: z.enum(FoundSource),
  /** What it is: the image of a container (`postgres:16`), or the program's name. */
  detail: z.string(),
  /** The Docker runtime that runs the container (`orbstack`, `colima`, `docker-desktop`); null for an installed server. */
  runtime: z.string().nullable(),
  /** The operator chose to hide it. */
  ignored: z.boolean(),
});

export type FoundDatabase = z.infer<typeof foundDatabaseSchema>;

export const foundDatabaseListSchema = z.object({
  data: z.array(foundDatabaseSchema),
  meta: z.object({ scanned_at: z.string() }),
});

export const ignoreFoundSchema = z.object({ key: z.string().min(1).max(200) });
