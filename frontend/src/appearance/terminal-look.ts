import { cssFontFamily, DEFAULT_FONT_STACKS, STANDARD_THEME_ID, slotFont, themeColorToHex } from '@ops-console/shared';
import { useMemo } from 'react';
import { useUi } from '../app/ui-store';
import { useAppearance } from './settings';
import { drawnTheme, useThemes } from './themes';

/** How a terminal draws: the terminal font from Settings › Appearance and, under a theme, the theme's terminal colours. */
export type TerminalLook = {
  fontFamily: string;
  fontSize: number;
  /** xterm reads `#RRGGBB` only, so these are hex; null keeps the console's dark terminal. */
  colors: { background: string; foreground: string; cursor: string; selectionBackground: string } | null;
};

export function useTerminalLook(): TerminalLook {
  const typography = useAppearance((state) => state.settings.typography);
  const mode = useUi((state) => state.theme);
  // Re-read when a pick, a theme or the draft changes.
  useThemes();
  const font = slotFont(typography, 'terminal');
  const { theme, colors } = drawnTheme(mode);
  const hex = (value: string) => themeColorToHex(value) ?? undefined;
  const background = hex(colors.terminalBackground);
  const foreground = hex(colors.terminalForeground);
  const cursor = hex(colors.terminalCursor);
  const selectionBackground = hex(colors.terminalSelection);
  const themed = theme.id !== STANDARD_THEME_ID;
  const fontFamily = cssFontFamily(font.family, DEFAULT_FONT_STACKS.mono);
  // One object while nothing changes, so a terminal redraws only on a real change.
  return useMemo(
    () => ({
      fontFamily,
      fontSize: font.size,
      colors:
        themed && background && foreground && cursor && selectionBackground
          ? { background, foreground, cursor, selectionBackground }
          : null,
    }),
    [fontFamily, font.size, themed, background, foreground, cursor, selectionBackground],
  );
}
