import { z } from 'zod';
import { RELEASE_REPO } from './release-channels';

/** What a Feedback report is about. */
export enum FeedbackKind {
  /** Something in the console broke or misbehaved. */
  Bug = 'bug',
  /** An instruction, tool or page was hard to follow. */
  Confusing = 'confusing',
  /** Something the console cannot do and should. */
  Missing = 'missing',
  Other = 'other',
}

/** Who wrote a Feedback report: a Session's agent, `ops-console feedback`, or the operator on Diagnostics. */
export enum FeedbackSource {
  Agent = 'agent',
  Cli = 'cli',
  Console = 'console',
}

/** When a Session's agent may file a Feedback report with `send_feedback`. */
export enum FeedbackMode {
  /** The agent has no `send_feedback` tool. */
  Off = 'off',
  /** Only when the operator asked for one in the Session. */
  OnRequest = 'on_request',
  /** Whenever the agent hits a problem with the console's own tools or pages. */
  On = 'on',
}

/** The `feedback` setting: Settings › Diagnostics › Feedback. */
export const feedbackSettingSchema = z.object({ mode: z.enum(FeedbackMode) });
export type FeedbackSetting = z.infer<typeof feedbackSettingSchema>;
export const FEEDBACK_SETTING_DEFAULT: FeedbackSetting = { mode: FeedbackMode.OnRequest };

/** Longest a report's text fields are; the scrubber keeps them within it. */
export const FEEDBACK_TEXT_MAX = 300;

/** Reports from one Session in an hour, so a looping agent cannot fill the list. */
export const FEEDBACK_PER_SESSION_HOUR = 3;
/** Reports from anywhere in an hour. */
export const FEEDBACK_PER_HOUR = 10;
/** Most turns a report's trace covers. */
export const FEEDBACK_TRACE_TURNS_MAX = 5;

const text = z.string().trim().max(FEEDBACK_TEXT_MAX);

export const feedbackInputSchema = z.object({
  kind: z.enum(FeedbackKind),
  /** The console tool, `ops-console` command or page it is about, or `general`. */
  subject: z.string().trim().min(1).max(100),
  expected: text,
  actual: text.min(1),
  /** What was done instead; empty for nothing. */
  workaround: text.default(''),
});
export type FeedbackInput = z.infer<typeof feedbackInputSchema>;

/** `POST /feedback`: a report from the CLI or the console, about a Session when `session_id` names one. */
export const feedbackBodySchema = feedbackInputSchema.extend({
  source: z.enum([FeedbackSource.Cli, FeedbackSource.Console]).default(FeedbackSource.Console),
  session_id: z.string().min(1).nullable().default(null),
  /** Turns of that Session the trace covers, counting the latest. */
  turns: z.number().int().min(1).max(FEEDBACK_TRACE_TURNS_MAX).default(1),
});
export type FeedbackBody = z.input<typeof feedbackBodySchema>;

/**
 * One tool call in a report's trace: which tool, never its input or output. A tool of the operator's own MCP servers
 * reads `mcp`, since its name says what the operator set up.
 */
export const feedbackTraceEntrySchema = z.object({
  /** 1 for the latest turn, 2 for the one before. */
  turn: z.number().int(),
  tool: z.string(),
  /** null while it ran or when it was cut off. */
  ok: z.boolean().nullable(),
  ms: z.number().int().nullable(),
});
export type FeedbackTraceEntry = z.infer<typeof feedbackTraceEntrySchema>;

/** A Feedback report, kept on this machine. Nothing sends it: `issue_url` opens a GitHub issue the operator files. */
export const feedbackReportSchema = z.object({
  id: z.string(),
  created_at: z.string(),
  source: z.enum(FeedbackSource),
  session_id: z.string().nullable(),
  kind: z.enum(FeedbackKind),
  subject: z.string(),
  expected: z.string(),
  actual: z.string(),
  workaround: z.string(),
  /** The console's version and the OS it ran on. */
  version: z.string(),
  platform: z.string(),
  trace: z.array(feedbackTraceEntrySchema),
  /** A new GitHub issue with the report filled in. */
  issue_url: z.string(),
});
export type FeedbackReport = z.infer<typeof feedbackReportSchema>;

/** `POST /triage`: what went wrong; both empty to have the agent ask. */
export const triageBodySchema = z.object({
  /** In the operator's words. */
  description: z.string().trim().max(4000).default(''),
  /** A Problem from Diagnostics: error causes and log lines, which other people may have worded. */
  problem: z.string().trim().max(4000).default(''),
});
export type TriageBody = z.input<typeof triageBodySchema>;

/** The Triage Session started. */
export const triageStartedSchema = z.object({ session_id: z.string(), title: z.string() });
export type TriageStarted = z.infer<typeof triageStartedSchema>;

/** The Triage facts: what the agent is handed about this install, as Markdown, secrets masked. */
export const triageFactsSchema = z.object({ text: z.string() });
export type TriageFacts = z.infer<typeof triageFactsSchema>;

/** The title of a Triage Session. */
export const TRIAGE_SESSION_TITLE = 'Triage an Ops Console problem';

const KIND_TITLE: Record<FeedbackKind, string> = {
  [FeedbackKind.Bug]: 'Bug',
  [FeedbackKind.Confusing]: 'Confusing',
  [FeedbackKind.Missing]: 'Missing',
  [FeedbackKind.Other]: 'Feedback',
};

/** The longest link browsers and GitHub take; a longer body is cut and says so. */
const MAX_ISSUE_LINK = 8000;

/** GitHub's new issue page with the report filled in: the operator opens it and files it, or not. */
export function feedbackIssueUrl(
  report: Pick<
    FeedbackReport,
    'kind' | 'subject' | 'expected' | 'actual' | 'workaround' | 'version' | 'platform' | 'trace'
  >,
): string {
  const title = `${KIND_TITLE[report.kind]}: ${report.subject}`;
  const trace = report.trace.map(
    (step) =>
      `- turn ${step.turn}: \`${step.tool}\` ${step.ok === null ? 'unfinished' : step.ok ? 'ok' : 'failed'}${step.ms === null ? '' : ` in ${step.ms} ms`}`,
  );
  const body = [
    ...(report.expected ? [`**What I expected**\n\n${report.expected}`] : []),
    `**What happened**\n\n${report.actual}`,
    ...(report.workaround ? [`**Workaround**\n\n${report.workaround}`] : []),
    ...(trace.length > 0 ? [`**Tool calls**\n\n${trace.join('\n')}`] : []),
    `Ops Console ${report.version} on ${report.platform}`,
  ].join('\n\n');
  const base = `https://github.com/${RELEASE_REPO}/issues/new`;
  const linkOf = (text: string) => `${base}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`;
  let link = linkOf(body);
  // Encoding grows text unevenly, so cut until it fits.
  for (let keep = body.length; link.length > MAX_ISSUE_LINK && keep > 0; ) {
    keep = Math.floor(keep * Math.min(0.95, MAX_ISSUE_LINK / link.length));
    link = linkOf(`${body.slice(0, keep)}\n\n(cut short: the full report is saved on my machine)`);
  }
  return link;
}
