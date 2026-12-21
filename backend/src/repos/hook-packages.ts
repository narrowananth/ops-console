import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/** Packages a Repo's hooks run through; a `package.json` naming one needs its packages installed before a commit. */
const HOOK_TOOLS = ['husky', 'lint-staged', 'lefthook', 'simple-git-hooks', '@commitlint/cli', 'yorkie', 'pre-commit'];

const packageJsonSchema = z
  .object({
    packageManager: z.string().optional(),
    dependencies: z.record(z.string(), z.unknown()).optional(),
    devDependencies: z.record(z.string(), z.unknown()).optional(),
    'lint-staged': z.unknown().optional(),
    'simple-git-hooks': z.unknown().optional(),
  })
  .loose();

/** The package manager and the install command a checkout's hooks need run first. */
export type PackageInstall = { manager: 'pnpm' | 'yarn' | 'bun' | 'npm'; command: string[] };

const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

/**
 * The install a commit in `dir` needs before its hooks can run: `dir` has a `package.json` that uses a hook tool (or a
 * `.husky` folder) and no `node_modules` yet. Null when nothing needs installing. The manager comes from
 * `packageManager`, else the lockfile.
 */
export async function hookPackagesNeeded(dir: string): Promise<PackageInstall | null> {
  const text = await readFile(path.join(dir, 'package.json'), 'utf8').catch(() => null);
  if (text === null || (await exists(path.join(dir, 'node_modules')))) return null;
  let parsed: z.infer<typeof packageJsonSchema>;
  try {
    parsed = packageJsonSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
  const named = { ...parsed.dependencies, ...parsed.devDependencies };
  const usesTool =
    HOOK_TOOLS.some((tool) => tool in named) ||
    parsed['lint-staged'] !== undefined ||
    parsed['simple-git-hooks'] !== undefined ||
    (await exists(path.join(dir, '.husky'))) ||
    (await exists(path.join(dir, 'lefthook.yml')));
  if (!usesTool) return null;
  return installFor(dir, parsed.packageManager);
}

async function installFor(dir: string, declared: string | undefined): Promise<PackageInstall> {
  const named = declared?.split('@')[0];
  if (named === 'pnpm' || (named === undefined && (await exists(path.join(dir, 'pnpm-lock.yaml'))))) {
    return { manager: 'pnpm', command: ['pnpm', 'install'] };
  }
  if (named === 'yarn' || (named === undefined && (await exists(path.join(dir, 'yarn.lock'))))) {
    return { manager: 'yarn', command: ['yarn', 'install'] };
  }
  if (
    named === 'bun' ||
    (named === undefined &&
      ((await exists(path.join(dir, 'bun.lock'))) || (await exists(path.join(dir, 'bun.lockb')))))
  ) {
    return { manager: 'bun', command: ['bun', 'install'] };
  }
  const locked = await exists(path.join(dir, 'package-lock.json'));
  return { manager: 'npm', command: locked ? ['npm', 'ci'] : ['npm', 'install'] };
}
