import { z } from 'zod';
import { Agent } from './agents';

/** When the operator finished or skipped Welcome; null on a console that has not shown it yet. */
export const WELCOME_SETTING = 'welcome_completed_at';
export const welcomeSettingSchema = z.iso.datetime().nullable();

/** `GET /welcome`: whether Welcome is done, and whether the console holds nothing yet (no Repo, no Session). */
export const welcomeStateSchema = z.object({
  completed_at: z.string().nullable(),
  fresh: z.boolean(),
});

export type WelcomeState = z.infer<typeof welcomeStateSchema>;

/** The agents whose past conversations Welcome finds and imports: their CLIs keep them as files on this machine. */
export const IMPORT_AGENTS = [Agent.Claude, Agent.Codex] as const;
export type ImportAgent = (typeof IMPORT_AGENTS)[number];

/** One past conversation an agent CLI kept for a folder. */
export const pastConversationSchema = z.object({
  agent: z.enum(IMPORT_AGENTS),
  /** The CLI's own id: Claude Code's session id, or Codex's thread id. */
  id: z.string(),
  title: z.string(),
  branch: z.string().nullable(),
  started_at: z.string().nullable(),
  last_active_at: z.string(),
  /** The Session it was imported as; null until it is. */
  session_id: z.string().nullable(),
});

export type PastConversation = z.infer<typeof pastConversationSchema>;

/** A folder the agent CLIs worked in, with what they left there. */
export const pastProjectSchema = z.object({
  path: z.string(),
  name: z.string(),
  /** The folder is still on disk. */
  exists: z.boolean(),
  /** The folder is in a git repository, so it can be a Repo. */
  git: z.boolean(),
  /** The Repo it already is; null before it is imported. */
  repo_id: z.string().nullable(),
  conversations: z.array(pastConversationSchema),
  last_active_at: z.string(),
  /** Picked at first: a git folder with three or more conversations in the last 30 days. */
  recent: z.boolean(),
});

export type PastProject = z.infer<typeof pastProjectSchema>;

/** `GET /welcome/past-work`: newest first; `agents` says which CLI folders were found at all. */
export const pastWorkSchema = z.object({
  projects: z.array(pastProjectSchema),
  agents: z.array(z.object({ agent: z.enum(IMPORT_AGENTS), folder: z.string(), found: z.boolean() })),
});

export type PastWork = z.infer<typeof pastWorkSchema>;

/** `POST /welcome/import`: the folders to make Repos, and whether their past conversations come in as Sessions. */
export const welcomeImportSchema = z.strictObject({
  paths: z.array(z.string().min(1)).min(1).max(200),
  conversations: z.boolean(),
});

export type WelcomeImport = z.infer<typeof welcomeImportSchema>;

export const welcomeImportResultSchema = z.object({
  repos: z.number().int(),
  sessions: z.number().int(),
  /** What was not imported, one line each: a folder that is no git repository, an agent with no account. */
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })),
});

export type WelcomeImportResult = z.infer<typeof welcomeImportResultSchema>;

/** Picked at first when it has this many conversations or more in the last `RECENT_DAYS`. */
export const RECENT_CONVERSATIONS = 3;
export const RECENT_DAYS = 30;

/** One past conversation, by its agent and the CLI's own id. */
export const pastConversationRefSchema = z.strictObject({ agent: z.enum(IMPORT_AGENTS), id: z.string().min(1) });

export type PastConversationRef = z.infer<typeof pastConversationRefSchema>;

/**
 * `POST /welcome/import-conversations`: the conversations picked one by one, each a Session in the Repo of the folder
 * it ran in (that folder's repository becomes a Repo when it is none yet). One already imported is skipped, so a retry
 * lands once.
 */
export const conversationImportSchema = z.strictObject({
  conversations: z.array(pastConversationRefSchema).min(1).max(500),
});

export type ConversationImport = z.infer<typeof conversationImportSchema>;
