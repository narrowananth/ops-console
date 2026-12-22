import { z } from 'zod';

/**
 * A Secret reference: a stored value that names where a secret lives instead of holding it, as 1Password's
 * `op://<vault>/<item>/<field>` (a section may come before the field). The daemon reads the secret at the moment of use.
 */
export const SECRET_REFERENCE = /^op:\/\/[^/\s]+\/[^/\s]+(?:\/[^/\s]+){1,2}(?:\?[^\s]*)?$/;

export const isSecretReference = (value: string): boolean => SECRET_REFERENCE.test(value.trim());

/** Settings › Secrets › 1Password: the account `op` reads from; empty for 1Password's own default. */
export const ONEPASSWORD_ACCOUNT_SETTING = 'onepassword_account';

export const onePasswordAccountSchema = z
  .string()
  .trim()
  .max(200)
  .regex(/^[\w.@:-]*$/, 'must be an account shorthand, sign-in address, email or user id');

export const SecretProviderId = { OnePassword: 'onepassword' } as const;
export type SecretProviderId = (typeof SecretProviderId)[keyof typeof SecretProviderId];

/** What the console knows of a Secret provider on this machine. */
export const secretProviderSchema = z.object({
  id: z.enum([SecretProviderId.OnePassword]),
  label: z.string(),
  /** How a reference to it starts: `op://`. */
  prefix: z.string(),
  /** Its CLI's version; null when the CLI is not installed. */
  version: z.string().nullable(),
  /** The account it reads from when signed in; null when not signed in. */
  signed_in_as: z.string().nullable(),
  /** The account Settings names; empty for the provider's default. */
  account: z.string(),
  /** Why it cannot read now, in words for the operator; null when it can. */
  problem: z.string().nullable(),
});
export type SecretProvider = z.infer<typeof secretProviderSchema>;

/** A Keychain item that holds Secret references, by its key (`connection:<id>`, `mcp:<name>`). */
export const secretReferenceUseSchema = z.object({
  key: z.string(),
  references: z.array(z.string()),
});
export type SecretReferenceUse = z.infer<typeof secretReferenceUseSchema>;

export const secretsOverviewSchema = z.object({
  providers: z.array(secretProviderSchema),
  uses: z.array(secretReferenceUseSchema),
});
export type SecretsOverview = z.infer<typeof secretsOverviewSchema>;

export const secretCheckBodySchema = z.object({
  reference: z.string().trim().refine(isSecretReference, 'must be a reference such as op://vault/item/field'),
});

/** A Secret check: whether a reference resolves. Never carries the secret. */
export const secretCheckResultSchema = z.object({
  ok: z.boolean(),
  /** Its length when it resolved, so an empty field shows; the problem when it did not. */
  message: z.string(),
});
export type SecretCheckResult = z.infer<typeof secretCheckResultSchema>;

export const secretAccountBodySchema = z.object({ account: onePasswordAccountSchema });
