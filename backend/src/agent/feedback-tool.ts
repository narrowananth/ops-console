import { tool } from '@anthropic-ai/claude-agent-sdk';
import {
  FEEDBACK_TRACE_TURNS_MAX,
  type FeedbackInput,
  FeedbackMode,
  type FeedbackReport,
  type FeedbackSetting,
  FeedbackSource,
  feedbackInputSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';

export const SEND_FEEDBACK_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__send_feedback`;

/** Who keeps the agent's Feedback reports. Set once by the Feedback module. */
export type FeedbackRecorder = {
  setting(): FeedbackSetting;
  record(
    input: FeedbackInput,
    from: { source: FeedbackSource; sessionId: string | null; turns: number },
    operatorAsked: boolean,
  ): FeedbackReport;
};

export const sendFeedbackInputSchema = feedbackInputSchema.extend({
  kind: feedbackInputSchema.shape.kind.describe(
    'bug: a console tool or page broke; confusing: an instruction, tool or page was hard to follow; missing: something the console cannot do and should; other.',
  ),
  subject: feedbackInputSchema.shape.subject.describe(
    'The console tool (such as browser_click), ops-console command or page it is about, or general.',
  ),
  expected: feedbackInputSchema.shape.expected.describe('What you expected, in one or two sentences.'),
  actual: feedbackInputSchema.shape.actual.describe('What happened instead, in one or two sentences.'),
  workaround: feedbackInputSchema.shape.workaround.describe('What you did instead; leave out for nothing.'),
  operator_asked: z.boolean().describe('Whether the operator asked you, in this Session, to file this report.'),
  turns: z
    .number()
    .int()
    .min(1)
    .max(FEEDBACK_TRACE_TURNS_MAX)
    .optional()
    .describe(
      `How many of this Session's latest turns the trace covers, 1 to ${FEEDBACK_TRACE_TURNS_MAX}; 1 by default.`,
    ),
});

/**
 * `send_feedback`: the agent files a Feedback report about the console itself. It is kept on this machine only, its
 * text scrubbed, with the tool names of the Session's latest turns; the operator sees it under Settings › Diagnostics.
 */
export function sendFeedbackTool(recorder: FeedbackRecorder, sessionId: string) {
  const asked = recorder.setting().mode === FeedbackMode.OnRequest ? ' Only when the operator asked you to.' : '';
  return tool(
    'send_feedback',
    `Files a Feedback report about Ops Console itself: one of its tools, ops-console commands or pages that broke, was confusing or is missing. Not for the operator's own code or services. The report is kept on this machine, never sent; secrets, paths and emails are taken out, and the tool names of this Session's latest turns are added. Keep each field short and plain.${asked} At most a few an hour.`,
    sendFeedbackInputSchema.shape,
    async ({ operator_asked, turns, ...input }) => {
      try {
        const report = recorder.record(
          input,
          { source: FeedbackSource.Agent, sessionId, turns: turns ?? 1 },
          operator_asked,
        );
        return {
          content: [
            {
              type: 'text' as const,
              text: `Saved feedback report ${report.id}. Nothing was sent. Tell the operator in one line; they can file it on GitHub from Settings › Diagnostics › Feedback.`,
            },
          ],
        };
      } catch (error) {
        const why = error instanceof ApiError ? error.message : 'it could not be saved';
        return { content: [{ type: 'text' as const, text: `No report was saved: ${why}` }], isError: true };
      }
    },
  );
}
