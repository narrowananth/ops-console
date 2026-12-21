import { readFileSync, writeFileSync } from 'node:fs';
import { DEFAULT_QUIT_SHORTCUT_MODE, type QuitShortcutMode, quitShortcutModeSchema } from '@ops-console/shared';
import { z } from 'zod';

const fileSchema = z.object({ quit_shortcut: quitShortcutModeSchema.optional() });

/**
 * The desktop app's own settings, in its data folder: the main process reads them where the page cannot reach, as the
 * quit keys are taken before the page sees them. A file that does not read is the defaults.
 */
export class DesktopSettings {
  constructor(private readonly file: string) {}

  private read(): z.infer<typeof fileSchema> {
    try {
      const parsed = fileSchema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }

  quitShortcut(): QuitShortcutMode {
    return this.read().quit_shortcut ?? DEFAULT_QUIT_SHORTCUT_MODE;
  }

  setQuitShortcut(mode: QuitShortcutMode): void {
    writeFileSync(this.file, `${JSON.stringify({ ...this.read(), quit_shortcut: mode }, null, 2)}\n`, { mode: 0o600 });
  }
}
