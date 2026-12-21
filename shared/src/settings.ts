import { z } from 'zod';

export const settingsPatchSchema = z
  .record(z.string(), z.unknown())
  .refine((body) => Object.keys(body).length > 0, 'at least one key');

export type Settings = Record<string, unknown>;

/** Handoff size: the most tokens a handoff may take when a Session moves to another agent program. */
export const HANDOFF_TOKENS_SETTING = 'handoff_tokens';
export const handoffTokensSchema = z
  .number({ error: 'must be a whole number from 1024 to 64000' })
  .int('must be a whole number from 1024 to 64000')
  .min(1024, 'must be a whole number from 1024 to 64000')
  .max(64000, 'must be a whole number from 1024 to 64000');
