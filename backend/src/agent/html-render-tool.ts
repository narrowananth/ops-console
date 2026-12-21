import { tool } from '@anthropic-ai/claude-agent-sdk';
import {
  HTML_PREVIEW_TOOL,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_LAYOUT_GUIDE,
  HTML_RENDER_MAX_FIT_HEIGHT,
  HTML_RENDER_MAX_HEIGHT,
  HTML_RENDER_MAX_HTML_CHARS,
  HTML_RENDER_MAX_TITLE_LENGTH,
  HTML_RENDER_MIN_HEIGHT,
  HTML_RENDER_THEME_GUIDE,
  HTML_RENDER_TOOL,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';
import { type HtmlPreview, HtmlRenderRefusal } from './html-renders';

export const HTML_RENDER_TOOL_NAME = `mcp__${CONSOLE_TOOLS_SERVER}__${HTML_RENDER_TOOL}`;
export const HTML_PREVIEW_TOOL_NAME = `mcp__${CONSOLE_TOOLS_SERVER}__${HTML_PREVIEW_TOOL}`;

const PAGE_RULES =
  'Self-contained: inline <style> and <script>. Local images as absolute paths are inlined. Public https URLs load as they are; local and private network addresses are blocked.';

const html = z.string().min(1).max(HTML_RENDER_MAX_HTML_CHARS).optional();
const pagePath = z.string().min(1).describe('Absolute path to a full HTML document, not a fragment.').optional();

export const htmlPreviewInputSchema = z.object({
  path: pagePath,
  html,
  width: z
    .number()
    .int()
    .optional()
    .describe(`CSS pixels, 240 to 1600. Default ${HTML_RENDER_COLUMN_WIDTH}. Use about 390 for phones.`),
  appearance: z.enum(['dark', 'light']).optional().describe('Override the viewer mode.'),
});

export const htmlRenderInputSchema = z.object({
  path: pagePath,
  html,
  title: z.string().min(1).max(HTML_RENDER_MAX_TITLE_LENGTH),
  height: z
    .number()
    .int()
    .describe(
      `Frame height in CSS pixels, ${HTML_RENDER_MIN_HEIGHT} to ${HTML_RENDER_MAX_HEIGHT}. Use the contentHeight from html_preview.`,
    ),
});

/** What the HTML render tools call: the HtmlRenders service. */
export interface HtmlRenderTools {
  preview(input: z.infer<typeof htmlPreviewInputSchema>, localImages: boolean): Promise<HtmlPreview>;
  publish(
    sessionId: string,
    callId: string,
    input: z.infer<typeof htmlRenderInputSchema>,
    localImages: boolean,
  ): Promise<unknown>;
}

type ToolAnswer = {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
};

/** A refusal's words reach the agent; anything else is the console's own failure. */
const refused = (error: unknown): ToolAnswer => ({
  content: [
    {
      type: 'text',
      text:
        error instanceof HtmlRenderRefusal || error instanceof ApiError
          ? error.message
          : `The console could not handle the page: ${error instanceof Error ? error.message : String(error)}`,
    },
  ],
  isError: true,
});

export async function runHtmlPreview(
  tools: HtmlRenderTools,
  input: z.infer<typeof htmlPreviewInputSchema>,
  localImages: boolean,
): Promise<ToolAnswer> {
  try {
    const { png, ...rest } = await tools.preview(input, localImages);
    return {
      content: [
        { type: 'image', data: png, mimeType: 'image/png' },
        { type: 'text', text: JSON.stringify(rest) },
      ],
    };
  } catch (error) {
    return refused(error);
  }
}

export async function runHtmlRender(
  tools: HtmlRenderTools,
  sessionId: string,
  callId: string,
  input: z.infer<typeof htmlRenderInputSchema>,
  localImages: boolean,
): Promise<ToolAnswer> {
  try {
    await tools.publish(sessionId, callId, input, localImages);
    return {
      content: [
        {
          type: 'text',
          text: "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
        },
      ],
    };
  } catch (error) {
    return refused(error);
  }
}

/**
 * `html_preview` and `html_render` for one run. `localImages`: the Session is in Full access, so the daemon may read a
 * page file and the local images it names for the agent. `callId` is the `html_render` call being run, set by the
 * PreToolUse hook. Both are read-only to the Session's folder, so plan mode keeps them.
 */
export function htmlRenderTools(
  tools: HtmlRenderTools,
  sessionId: string,
  localImages: boolean,
  callId: () => string,
) {
  return [
    tool(
      HTML_PREVIEW_TOOL,
      `Check HTML before html_render. Returns a PNG, contentHeight, and console output. ${PAGE_RULES} Theme and layout rules are in html_render.`,
      htmlPreviewInputSchema.shape,
      (args) => runHtmlPreview(tools, args, localImages),
      { annotations: { title: 'Preview HTML', readOnlyHint: true, destructiveHint: false, openWorldHint: true } },
    ),
    tool(
      HTML_RENDER_TOOL,
      `Show a finished HTML page (chart, diagram, mockup) inline in this Session, above your final reply. Do not announce or restate the page. The frame fits its height to ${HTML_RENDER_MAX_FIT_HEIGHT}px. ${PAGE_RULES} ${HTML_RENDER_LAYOUT_GUIDE} ${HTML_RENDER_THEME_GUIDE}`,
      htmlRenderInputSchema.shape,
      (args) => runHtmlRender(tools, sessionId, callId() || crypto.randomUUID(), args, localImages),
      { annotations: { title: 'Render HTML', readOnlyHint: true, destructiveHint: false, openWorldHint: true } },
    ),
  ];
}
