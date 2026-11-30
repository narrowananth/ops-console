import { z } from 'zod';

/** The command line tools the Mac may already have set up, which the console finds and sorts the commands of. */
export const LOCAL_TOOL_IDS = ['docker', 'kubectl', 'helm', 'terraform', 'tofu', 'aws', 'gcloud', 'az'] as const;

/**
 * The programs a Connector runs or installs with. They are listed under On this Mac beside the Local tools, but a run is
 * not told about them and no command of them is classed.
 */
export const CONNECTOR_PROGRAM_IDS = [
  'pup',
  'gh',
  'github-mcp-server',
  'glab',
  'bkt',
  'slashdocs',
  'uvx',
  'npx',
  'brew',
] as const;

/** Every program the scan looks for: the Local tools first, then the Connector programs. */
export const PROGRAM_IDS = [...LOCAL_TOOL_IDS, ...CONNECTOR_PROGRAM_IDS] as const;

export const localToolIdSchema = z.enum(PROGRAM_IDS);

/** A program the Mac may have: a Local tool, or a program a Connector uses. */
export type LocalToolId = z.infer<typeof localToolIdSchema>;

/** `tool` is one of the eight Local tools the agent is told about; `connector` is a program a Connector uses. */
export const localToolKindSchema = z.enum(['tool', 'connector']);

export type LocalToolKind = z.infer<typeof localToolKindSchema>;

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
  /** The fields below default, so a daemon from before Connector programs still parses. */
  kind: localToolKindSchema.default('tool'),
  /** The Connectors that use it, by name; empty for a Local tool. */
  used_by: z.array(z.string()).default([]),
  /** Whether the console can install it with Homebrew. */
  installable: z.boolean().default(true),
  /** Where to get a program the console cannot install; null otherwise. */
  hint: z.string().nullable().default(null),
});

export type LocalTool = z.infer<typeof localToolSchema>;

/** The tools the operator asks to install; each has a fixed Homebrew command in the daemon. */
export const localToolInstallSchema = z.object({ ids: z.array(localToolIdSchema).min(1).max(PROGRAM_IDS.length) });

export type LocalToolInstall = z.infer<typeof localToolInstallSchema>;

/** Marks a kube context PROD, or unmarks it: a change to it asks in every Access mode. */
export const kubeContextProdSchema = z.object({ context: z.string().min(1).max(200), prod: z.boolean() });

export type KubeContextProd = z.infer<typeof kubeContextProdSchema>;

export const localToolListSchema = z.object({ data: z.array(localToolSchema) });

/** How a command of one of these tools changes things: `read` runs, `write` asks except in full access, `destructive` always asks. */
export type CommandClass = 'read' | 'write' | 'destructive';
