import { tool } from '@anthropic-ai/claude-agent-sdk';
import {
  BUILT_IN_THEME_IDS,
  publishedThemeFileSchema,
  STANDARD_THEME_ID,
  THEME_GUIDE,
  ThemeDefaultAppearance,
  type ThemeDefaultsInput,
  type ThemesState,
} from '@ops-console/shared';
import { z } from 'zod';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';
import { type ToolResult, text } from './session-tools';

export const READ_THEME_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__read_theme`;
export const SET_THEME_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__set_theme`;

/** Who reads and sets the Environment theme for the theme tools. Set once by the Themes module. */
export type ThemeTools = {
  state(): Promise<ThemesState>;
  setDefaults(input: ThemeDefaultsInput, byAgent: boolean): Promise<ThemesState>;
};

export const setThemeInputSchema = z.object({
  theme_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,47}$/)
    .optional()
    .describe(
      `The theme every browser of this console switches to: a Published theme's id, ${STANDARD_THEME_ID} (the standard theme) or a built-in (${BUILT_IN_THEME_IDS.join(', ')}). With theme, the id to publish it under.`,
    ),
  theme: publishedThemeFileSchema
    .optional()
    .describe(
      'A theme to publish under theme_id first: name, appearance, canvas and accent (hex), colors, variants, css.',
    ),
  appearance: z
    .enum(ThemeDefaultAppearance)
    .optional()
    .describe('The mode every browser switches to: light, dark or system.'),
});

/**
 * `read_theme` and `set_theme`: the agent restyles the console for every browser, as `ops-console theme set` does. A
 * browser takes a set once; the operator's own later pick in that browser wins.
 */
export function themeTools(themes: ThemeTools) {
  const answer = async (work: () => Promise<unknown>): Promise<ToolResult> => {
    try {
      return text(await work());
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { content: [{ type: 'text' as const, text: `The theme was not changed: ${why}` }], isError: true };
    }
  };
  return [
    tool(
      'read_theme',
      'Reads how to restyle Ops Console (the guide), the Environment theme and mode every browser follows, the Published themes and the folder their files and background images live in. Read it before set_theme.',
      {},
      () =>
        answer(async () => {
          const state = await themes.state();
          return {
            guide: THEME_GUIDE,
            themes_dir: state.themes_dir,
            environment: state.defaults,
            published: state.themes,
            built_in: [STANDARD_THEME_ID, ...BUILT_IN_THEME_IDS],
          };
        }),
    ),
    tool(
      'set_theme',
      'Sets the Environment theme or mode, which every browser of this console switches to once. Give theme_id alone to pick a Published or built-in theme; theme_id with theme to publish a new theme and pick it; appearance for the mode. Make small changes and ask the operator how it looks.',
      setThemeInputSchema.shape,
      (args) =>
        answer(async () => {
          const input = setThemeInputSchema.parse(args);
          if (input.theme !== undefined && input.theme_id === undefined) throw new Error('theme needs a theme_id');
          if (input.theme_id === undefined && input.appearance === undefined) {
            throw new Error('give a theme_id, an appearance, or both');
          }
          const state = await themes.setDefaults(input, true);
          return { environment: state.defaults };
        }),
    ),
  ];
}
