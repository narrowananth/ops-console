import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  channelOfVersion,
  DEFAULT_QUIT_SHORTCUT_MODE,
  type QuitShortcutMode,
  quitShortcutModeSchema,
  ReleaseChannel,
} from '@ops-console/shared';
import { z } from 'zod';

const sourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('folder'), path: z.string() }),
  /** The server's identity key, so a new identity at a saved address asks again. */
  z.object({ kind: z.literal('server'), url: z.string(), public_key: z.string() }),
]);
export type SavedFrontend = z.infer<typeof sourceSchema>;

const fileSchema = z.object({
  /** The Desktop app's Update track; its own build's track until the operator picks one. */
  update_channel: z.enum(ReleaseChannel).optional(),
  /** The Custom frontend this device trusted; null shows the daemon's own. */
  custom_frontend: sourceSchema.nullable().default(null),
  /** The first launch's link of the `ops-console` command ran, or was refused: it never runs again by itself. */
  cli_first_launch: z.boolean().default(false),
  /** Cmd+Q / Ctrl+Q: hold, press twice or quit at once. The main process reads it, as the keys never reach the page. */
  quit_shortcut: quitShortcutModeSchema.optional(),
  /** Settings › General › SnapShot: the global shortcut is registered while on. */
  snapshot: z.boolean().default(true),
  /** The console's interface language as the page last said, for the menus and dialogs before a page loads. */
  language: z.string().max(20).nullable().default(null),
});
export type DesktopSettingsFile = z.infer<typeof fileSchema>;

/** `settings.json` in the Desktop app's own folder: what this device keeps, apart from the daemon's settings. */
export class DesktopSettings {
  private value: DesktopSettingsFile;
  /** Whether the file was there when the app started: a fresh install has none. */
  readonly existed: boolean;

  constructor(
    private readonly file: string,
    private readonly appVersion: string,
  ) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      raw = null;
    }
    this.existed = raw !== null;
    const parsed = fileSchema.safeParse(raw ?? {});
    this.value = parsed.success ? parsed.data : fileSchema.parse({});
  }

  get channel(): ReleaseChannel {
    return this.value.update_channel ?? channelOfVersion(this.appVersion);
  }

  get customFrontend(): SavedFrontend | null {
    return this.value.custom_frontend;
  }

  get cliFirstLaunch(): boolean {
    return this.value.cli_first_launch;
  }

  quitShortcut(): QuitShortcutMode {
    return this.value.quit_shortcut ?? DEFAULT_QUIT_SHORTCUT_MODE;
  }

  get snapshot(): boolean {
    return this.value.snapshot;
  }

  get language(): string | null {
    return this.value.language;
  }

  setQuitShortcut(mode: QuitShortcutMode): void {
    this.update({ quit_shortcut: mode });
  }

  setSnapshot(enabled: boolean): void {
    this.update({ snapshot: enabled });
  }

  setLanguage(language: string | null): void {
    this.update({ language });
  }

  /** Writes through a temporary file, so a crash never leaves half a file. Throws when the folder is not writable. */
  update(patch: Partial<DesktopSettingsFile>): void {
    const next = { ...this.value, ...patch };
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
    this.value = next;
  }
}
