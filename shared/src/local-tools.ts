import { z } from 'zod';

/** The command line tools the Mac may already have set up, which the console finds and sorts the commands of. */
export const LOCAL_TOOL_IDS = [
  'docker',
  'kubectl',
  'helm',
  'terraform',
  'tofu',
  'aws',
  'gcloud',
  'az',
  'nginx',
] as const;

/**
 * The programs a Connector or an agent runs or installs with, and Tailscale, which Remote access runs. They are listed
 * under On this Mac beside the Local tools, but a run is not told about them and no command of them is classed.
 */
const CONNECTOR_PROGRAM_IDS = [
  'pup',
  'gh',
  'github-mcp-server',
  'glab',
  'bkt',
  'slashdocs',
  'uvx',
  'npx',
  'brew',
  'cursor-agent',
  'tailscale',
] as const;

/** Every program the scan looks for: the Local tools first, then the Connector programs. */
export const PROGRAM_IDS = [...LOCAL_TOOL_IDS, ...CONNECTOR_PROGRAM_IDS] as const;

const localToolIdSchema = z.enum(PROGRAM_IDS);

/** A program the Mac may have: a Local tool, or a program a Connector uses. */
export type LocalToolId = z.infer<typeof localToolIdSchema>;

/** `tool` is one of the nine Local tools the agent is told about; `connector` is a program a Connector uses. */
const localToolKindSchema = z.enum(['tool', 'connector']);

/**
 * One fact a tool reports: a Docker context, a kube context (`note` "current" for the one in use), an AWS profile,
 * nginx's log folder (`note` "logs").
 */
const localToolItemSchema = z.object({ name: z.string(), note: z.string().nullable() });

export type LocalToolItem = z.infer<typeof localToolItemSchema>;

/** A command that installs a program, labelled with who documents it: `apt`, `winget`, `Kubernetes`. */
const localToolCommandSchema = z.object({ label: z.string(), command: z.string() });

export type LocalToolCommand = z.infer<typeof localToolCommandSchema>;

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
  /** True while the console installs it: one program at a time. */
  installing: z.boolean(),
  items: z.array(localToolItemSchema),
  /** The fields below default, so an older daemon still parses. */
  kind: localToolKindSchema.default('tool'),
  /** The Connectors that use it, by name; empty for a Local tool. */
  used_by: z.array(z.string()).default([]),
  /** Whether the console can install it on this OS: Homebrew, winget, the distribution's packages or the vendor's build. */
  installable: z.boolean().default(true),
  /** Where to get a program the console cannot install; null otherwise. */
  hint: z.string().nullable().default(null),
  /** Waiting behind the install that runs. */
  queued: z.boolean().default(false),
  /**
   * The vendor's own commands that install it on this OS, CPU and Linux distribution, for the operator to run in a
   * terminal; empty where there is none.
   */
  commands: z.array(localToolCommandSchema).default([]),
  /** The installer's last lines while it installs this program and after its install failed; empty otherwise. */
  output: z.array(z.string()).default([]),
  /** Its last install failed; `detail` says why. Stays until the next install or Sync. */
  install_failed: z.boolean().default(false),
});

export type LocalTool = z.infer<typeof localToolSchema>;

/** The tools the operator asks to install; each has a fixed install route in the daemon. */
export const localToolInstallSchema = z.object({ ids: z.array(localToolIdSchema).min(1).max(PROGRAM_IDS.length) });

export type LocalToolInstall = z.infer<typeof localToolInstallSchema>;

export const localToolListSchema = z.object({ data: z.array(localToolSchema) });

/** How a command of one of these tools changes things: it reads, writes, or deletes (`destructive`). */
export type CommandClass = 'read' | 'write' | 'destructive';
