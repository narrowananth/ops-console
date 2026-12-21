import { type FSWatcher, watch } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  compileKeybindingRule,
  DEFAULT_KEYBINDINGS,
  ErrorCode,
  KEYBINDINGS_FILE,
  type KeybindingIssue,
  type KeybindingRule,
  type KeybindingSave,
  type KeybindingsState,
  keybindingRuleSchema,
  MAX_KEYBINDINGS_COUNT,
  mergeWithDefaultKeybindings,
  sameKeybindingRule,
  shortcutContext,
} from '@ops-console/shared';
import { DATA_DIR } from '../common/data-dir';
import { ApiError, validationFailed } from '../common/errors';
import { WsHub } from '../common/ws-hub';

/** Saves to the file come this long after the last change event, once the editor has flushed it. */
const SETTLE_MS = 100;

/** One entry of the file as written, with its rule when this build can use it. */
type Entry = { value: unknown; rule: KeybindingRule | null };

type Loaded = { entries: Entry[]; issues: KeybindingIssue[] } | { malformed: string };

function decodeEntry(value: unknown): KeybindingRule | string {
  const parsed = keybindingRuleSchema.safeParse(value);
  if (!parsed.success)
    return parsed.error.issues.map((issue) => `${issue.path.join('.') || 'entry'}: ${issue.message}`).join('; ');
  if (!compileKeybindingRule(parsed.data))
    return `cannot read key "${parsed.data.key}" or when "${parsed.data.when ?? ''}"`;
  return parsed.data;
}

/**
 * `keybindings.json` in the data folder: the operator's rules over the default ones. A missing file gets the defaults
 * written; new defaults join an existing file at start without overwriting a command the operator set; invalid entries
 * are ignored and reported, and kept in the file when a save rewrites it. Edits by hand apply as soon as they are saved.
 */
@Injectable()
export class KeybindingsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('keybindings');
  private readonly file: string;
  private state: KeybindingsState;
  /** Writes run one after another, each reading the file the last one left. */
  private queue: Promise<unknown> = Promise.resolve();
  private watcher: FSWatcher | null = null;
  private settle: NodeJS.Timeout | null = null;

  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(WsHub) private readonly hub: WsHub,
  ) {
    this.file = path.join(dataDir, KEYBINDINGS_FILE);
    this.state = { rules: [...DEFAULT_KEYBINDINGS], issues: [], path: this.file };
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.serial(() => this.syncDefaults());
    this.state = await this.loadState();
    this.watcher = watch(this.dataDir, (_kind, name) => {
      if (name !== KEYBINDINGS_FILE) return;
      if (this.settle) clearTimeout(this.settle);
      this.settle = setTimeout(() => void this.revalidate(), SETTLE_MS);
    });
  }

  onModuleDestroy(): void {
    this.watcher?.close();
    if (this.settle) clearTimeout(this.settle);
  }

  read(): KeybindingsState {
    return this.state;
  }

  /** Saves a rule, replacing `replace` when given. A command's first saved rule keeps its other defaults in the file. */
  save(input: KeybindingSave): Promise<KeybindingsState> {
    const { replace, ...fields } = input;
    const rule: KeybindingRule = fields.when === undefined ? { key: fields.key, command: fields.command } : fields;
    if (!compileKeybindingRule(rule))
      throw validationFailed(`cannot read key "${rule.key}" or when "${rule.when ?? ''}"`);
    return this.serial(async () => {
      const entries = await this.writableEntries();
      const custom = entries.flatMap((entry) => (entry.rule ? [entry.rule] : []));
      // A saved rule overrides every default of its command, so the defaults still in force are written beside it.
      const siblings = custom.some((one) => one.command === rule.command)
        ? []
        : DEFAULT_KEYBINDINGS.filter(
            (one) =>
              one.command === rule.command &&
              !(replace && sameKeybindingRule(one, replace)) &&
              !sameKeybindingRule(one, rule),
          );
      const retained = entries.filter(
        (entry) =>
          !entry.rule ||
          (!(replace && sameKeybindingRule(entry.rule, replace)) && !sameKeybindingRule(entry.rule, rule)),
      );
      const slots = MAX_KEYBINDINGS_COUNT - 1;
      if (siblings.length > 0 && retained.length + siblings.length > slots) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          'Not enough room to save this shortcut and its inherited shortcuts.',
        );
      }
      await this.write([...siblings, ...retained.slice(-slots).map((entry) => entry.value), rule]);
      return this.reloadAndEmit();
    });
  }

  /** Takes a rule out of the file. A default it removes comes back at the next start unless the command has another rule. */
  remove(target: KeybindingRule): Promise<KeybindingsState> {
    return this.serial(async () => {
      const entries = await this.writableEntries();
      await this.write(
        entries.filter((entry) => !entry.rule || !sameKeybindingRule(entry.rule, target)).map((entry) => entry.value),
      );
      return this.reloadAndEmit();
    });
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Loaded | null> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      return { malformed: `expected JSON array (${(error as Error).message})` };
    }
    if (!Array.isArray(raw)) return { malformed: 'expected JSON array' };
    const issues: KeybindingIssue[] = [];
    const entries = raw.map((value: unknown, index): Entry => {
      const decoded = decodeEntry(value);
      if (typeof decoded === 'string') {
        issues.push({ kind: 'keybindings.invalid-entry', index, message: decoded });
        return { value, rule: null };
      }
      return { value, rule: decoded };
    });
    return { entries, issues };
  }

  /** The entries a save keeps; a file that is not a JSON array is refused rather than overwritten. */
  private async writableEntries(): Promise<Entry[]> {
    const loaded = await this.load();
    if (loaded === null) return [];
    if ('malformed' in loaded) {
      throw new ApiError(409, ErrorCode.InvalidState, `${KEYBINDINGS_FILE} is not a JSON array; fix it by hand first`);
    }
    return loaded.entries;
  }

  private async loadState(): Promise<KeybindingsState> {
    const loaded = await this.load();
    if (loaded === null) return { rules: mergeWithDefaultKeybindings([]), issues: [], path: this.file };
    if ('malformed' in loaded) {
      return {
        rules: mergeWithDefaultKeybindings([]),
        issues: [{ kind: 'keybindings.malformed-config', message: loaded.malformed }],
        path: this.file,
      };
    }
    const custom = loaded.entries.flatMap((entry) => (entry.rule ? [entry.rule] : []));
    return { rules: mergeWithDefaultKeybindings(custom), issues: loaded.issues, path: this.file };
  }

  /** Writes the defaults to a missing file, or puts the defaults a file lacks in front of its own rules. */
  private async syncDefaults(): Promise<void> {
    const loaded = await this.load();
    if (loaded === null) {
      await this.write(DEFAULT_KEYBINDINGS);
      return;
    }
    if ('malformed' in loaded || loaded.issues.length > 0) {
      this.log.warn(`not adding new default keybindings: ${KEYBINDINGS_FILE} has entries it cannot read`);
      return;
    }
    const custom = loaded.entries.flatMap((entry) => (entry.rule ? [entry.rule] : []));
    const commands = new Set(custom.map((rule) => rule.command));
    const missing = DEFAULT_KEYBINDINGS.filter((rule) => {
      if (commands.has(rule.command)) return false;
      const taken = custom.find((one) => shortcutContext(one) === shortcutContext(rule));
      if (taken) this.log.warn(`not adding default ${rule.command} on ${rule.key}: ${taken.command} uses it`);
      return !taken;
    });
    const added = missing.slice(0, Math.max(0, MAX_KEYBINDINGS_COUNT - custom.length));
    // In front, so the operator's rules win where both apply.
    if (added.length > 0) await this.write([...added, ...loaded.entries.map((entry) => entry.value)]);
  }

  private async write(entries: readonly unknown[]): Promise<void> {
    const temp = `${this.file}.tmp`;
    await writeFile(temp, `${JSON.stringify(entries, null, 2)}\n`);
    await rename(temp, this.file);
  }

  private async reloadAndEmit(): Promise<KeybindingsState> {
    this.state = await this.loadState();
    this.emit();
    return this.state;
  }

  /** After a change on disk: tells the browsers only when what is in force or what is wrong changed. */
  private async revalidate(): Promise<void> {
    await this.serial(async () => {
      const next = await this.loadState();
      const changed = JSON.stringify(next) !== JSON.stringify(this.state);
      this.state = next;
      if (changed) this.emit();
    }).catch((error: unknown) => this.log.warn(`could not read ${KEYBINDINGS_FILE}: ${String(error)}`));
  }

  private emit(): void {
    this.hub.publish({ event: 'keybindings.changed', at: new Date().toISOString(), data: {} });
  }
}
