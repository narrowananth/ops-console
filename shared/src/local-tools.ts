import { z } from 'zod';

/** The command line tools the Mac may already have set up, which the console finds and sorts the commands of. */
export const LOCAL_TOOL_IDS = ['docker', 'kubectl', 'helm', 'terraform', 'tofu', 'aws', 'gcloud', 'az'] as const;

export const localToolIdSchema = z.enum(LOCAL_TOOL_IDS);

export type LocalToolId = z.infer<typeof localToolIdSchema>;

/**
 * One fact a tool reports: a Docker context, a kube context (`note` "current" for the one in use), an AWS profile.
 * `prod` is true for a kube context the operator marked PROD, and false for every other item.
 */
export const localToolItemSchema = z.object({ name: z.string(), note: z.string().nullable(), prod: z.boolean() });

export type LocalToolItem = z.infer<typeof localToolItemSchema>;

/**
 * A tool found on the operator's login PATH. `detail` is a short state ("installed, not running", the reason a check
 * failed); `items` hold names only, never a token, a certificate or a path to a credential.
 */
export const localToolSchema = z.object({
  id: localToolIdSchema,
  name: z.string(),
  found: z.boolean(),
  version: z.string().nullable(),
  detail: z.string().nullable(),
  /** True while Homebrew installs it. */
  installing: z.boolean(),
  items: z.array(localToolItemSchema),
});

export type LocalTool = z.infer<typeof localToolSchema>;

/** The tools the operator asks to install; each has a fixed Homebrew command in the daemon. */
export const localToolInstallSchema = z.object({ ids: z.array(localToolIdSchema).min(1).max(LOCAL_TOOL_IDS.length) });

export type LocalToolInstall = z.infer<typeof localToolInstallSchema>;

/** Marks a kube context PROD, or unmarks it: a change to it asks in every Access mode. */
export const kubeContextProdSchema = z.object({ context: z.string().min(1).max(200), prod: z.boolean() });

export type KubeContextProd = z.infer<typeof kubeContextProdSchema>;

export const localToolListSchema = z.object({ data: z.array(localToolSchema) });

/** How a command of one of these tools changes things: `read` runs, `write` asks except in full access, `destructive` always asks. */
export type CommandClass = 'read' | 'write' | 'destructive';
