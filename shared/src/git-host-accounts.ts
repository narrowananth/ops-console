import { z } from 'zod';
import { GitHost } from './repos';

/** How a Git host account signs in. */
export enum HostAuth {
  /** The host's CLI signed in on this machine (`gh`, `glab`, `az`), as the operator, through its browser sign-in. */
  Cli = 'cli',
  /** A token the operator pasted, kept in the Keychain as `git-host-token:<id>`. */
  Token = 'token',
}

export enum HostAccountStatus {
  Ok = 'ok',
  /** A CLI sign-in waits on the operator in the browser. */
  SigningIn = 'signing_in',
  /** The last check failed: the token was refused, or the CLI is signed out. */
  Failed = 'failed',
}

/** The hosts a Git host account can be added for: Bitbucket signs in through `bkt` alone. */
export const ACCOUNT_HOSTS = [GitHost.Github, GitHost.Gitlab, GitHost.AzureDevops, GitHost.Forgejo] as const;

/** A hostname, lowercase, with no scheme, port or path. */
const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export const gitHostAccountSchema = z.object({
  id: z.string(),
  host: z.enum(GitHost),
  /** The server's hostname: a public one such as `github.com`, or a self-hosted one such as `git.example.com`. */
  server: z.string(),
  /** Who it signs in as; null until the first check. */
  login: z.string().nullable(),
  auth: z.enum(HostAuth),
  status: z.enum(HostAccountStatus),
  /** Why the last check failed; null when it worked. */
  error: z.string().nullable(),
  /** Repos that use it. */
  repo_count: z.number().int(),
  created_at: z.string(),
});

export type GitHostAccount = z.infer<typeof gitHostAccountSchema>;

export const gitHostAccountListSchema = z.object({
  data: z.array(gitHostAccountSchema),
  meta: z.object({ next_cursor: z.null() }),
});

/** `POST /git-host-accounts`: a token account, checked before it is kept, or a CLI sign-in started. */
export const createGitHostAccountSchema = z
  .strictObject({
    host: z.enum(ACCOUNT_HOSTS),
    server: z.string().trim().toLowerCase().regex(HOSTNAME, 'a hostname such as git.example.com'),
    auth: z.enum(HostAuth),
    /** Required for a token account; never sent back. */
    token: z.string().trim().min(8).max(500).optional(),
  })
  .refine((body) => body.auth !== HostAuth.Token || body.token !== undefined, {
    message: 'a token',
    path: ['token'],
  })
  .refine((body) => body.auth !== HostAuth.Cli || body.host !== GitHost.Forgejo, {
    message: 'Forgejo has no CLI sign-in; paste a token',
    path: ['auth'],
  });

export type CreateGitHostAccount = z.infer<typeof createGitHostAccountSchema>;

/** A started CLI sign-in: the page to open and the one-time code to enter there, when the CLI printed them. */
export const hostSignInSchema = z.object({
  account: gitHostAccountSchema,
  code: z.string().nullable(),
  url: z.string().nullable(),
});

export type HostSignIn = z.infer<typeof hostSignInSchema>;

/** Whether the operator starred the Repo on its host. */
export const repoStarSchema = z.object({ starred: z.boolean() });
