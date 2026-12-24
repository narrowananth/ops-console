import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  BUILT_IN_THEME_IDS,
  PUBLISHED_THEME_ID,
  publishedThemeFileSchema,
  type Runtime,
  STANDARD_THEME_ID,
  ThemeDefaultAppearance,
  type ThemesState,
  themesStateSchema,
} from '@ops-console/shared';
import { call } from './daemon-call';
import { plain, plainLine } from './plain';

const THEME_USAGE =
  'Usage: ops-console theme show | theme set <id|file.json> [--id <id>] [--appearance light|dark|system] | theme set --appearance light|dark|system | theme clear';

const APPEARANCES = Object.values(ThemeDefaultAppearance) as string[];

/** The value after `flag`, or undefined. */
const flag = (args: string[], name: string): string | undefined => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};

/** The words that are not a flag or a flag's value. */
const positional = (args: string[]): string[] =>
  args.filter((arg, at) => !arg.startsWith('--') && !args[at - 1]?.startsWith('--'));

const looksLikePath = (target: string) =>
  /\.json$/i.test(target) || target.includes('/') || target.includes('\\') || target.startsWith('~');

const expandHome = (target: string) =>
  target === '~' || target.startsWith('~/') ? path.join(homedir(), target.slice(1)) : target;

/** `theme-file.json` → `theme-file`: lowercase, letters, digits and dashes, up to 48. */
const idOfFile = (file: string) =>
  path
    .basename(file)
    .replace(/\.json$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

function print(state: ThemesState): void {
  const { defaults } = state;
  const theme = defaults.theme === '' ? (defaults.theme_set_at ? STANDARD_THEME_ID : null) : defaults.theme;
  console.log(`environment theme  ${plainLine(theme ?? 'not set')}`);
  console.log(`environment mode   ${defaults.appearance === '' ? 'not set' : defaults.appearance}`);
  console.log(
    `published          ${state.themes.length === 0 ? 'none' : state.themes.map((one) => one.id).join(', ')}`,
  );
  console.log(`built in           ${[STANDARD_THEME_ID, ...BUILT_IN_THEME_IDS].join(', ')}`);
  console.log(`themes folder      ${state.themes_dir}`);
}

/**
 * `theme show | set | clear`: the Environment theme and mode, which every browser of this console switches to once.
 * `set` takes a theme id, or a theme file to publish and pick in one step.
 */
export async function theme(runtime: Runtime, args: string[]): Promise<number> {
  const [action, target, ...extra] = positional(args);
  if (action === 'show' && target === undefined) {
    const answer = await call(runtime, 'GET', '/themes', themesStateSchema);
    if (!answer.ok) {
      console.error(`Could not read the themes: ${plain(answer.message)}`);
      return 1;
    }
    print(answer.data);
    return 0;
  }
  if (action === 'clear' && target === undefined) {
    const answer = await call(runtime, 'DELETE', '/themes/defaults', themesStateSchema);
    if (!answer.ok) {
      console.error(`The theme was not cleared: ${plain(answer.message)}`);
      return 1;
    }
    console.log('Environment theme cleared: browsers keep the theme they have.');
    return 0;
  }
  const appearance = flag(args, '--appearance');
  const id = flag(args, '--id');
  if (
    action !== 'set' ||
    extra.length > 0 ||
    (target === undefined && appearance === undefined) ||
    (appearance !== undefined && !APPEARANCES.includes(appearance)) ||
    (id !== undefined && target === undefined)
  ) {
    console.error(THEME_USAGE);
    return 2;
  }
  const body: Record<string, unknown> = appearance === undefined ? {} : { appearance };
  let published: string | null = null;
  if (target !== undefined && looksLikePath(target)) {
    const file = path.resolve(expandHome(target));
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      console.error(`${target} is not a readable JSON file.`);
      return 1;
    }
    const parsed = publishedThemeFileSchema.safeParse(raw);
    if (!parsed.success) {
      console.error(
        `${target} is not a theme file: it needs a name, an appearance, and a canvas and accent or colors.`,
      );
      return 1;
    }
    const themeId = id ?? idOfFile(file);
    if (!PUBLISHED_THEME_ID.test(themeId)) {
      console.error(`"${themeId}" cannot be a theme id; give one with --id (lowercase letters, digits and dashes).`);
      return 2;
    }
    body.theme_id = themeId;
    body.theme = parsed.data;
    published = themeId;
  } else if (target !== undefined) {
    if (id !== undefined) {
      console.error('--id names a theme file being published; it does not go with a theme id.');
      return 2;
    }
    body.theme_id = target;
  }
  const answer = await call(runtime, 'PUT', '/themes/defaults', themesStateSchema, body);
  if (!answer.ok) {
    console.error(`The theme was not set: ${plain(answer.message)}`);
    return 1;
  }
  if (published) console.log(`Published ${target} as "${published}".`);
  print(answer.data);
  return 0;
}
