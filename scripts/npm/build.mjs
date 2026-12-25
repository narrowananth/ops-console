// Builds the `ops-console` npm package for one release:
//   node scripts/npm/build.mjs <version> <out-dir>
// The package is the launcher (launcher.mjs) and the release's install scripts: `npx ops-console` installs that release
// with them and runs it. The release workflow publishes it when an NPM_TOKEN secret is set.
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const here = import.meta.dirname;
const repo = path.join(here, '../..');

/** The package's package.json: a nightly goes out under the `nightly` dist-tag, a stable release under `latest`. */
export function packageJson(version) {
  if (!/^\d+\.\d+\.\d+(-nightly\.\d{8}\.\d+)?$/.test(version))
    throw new Error(`version "${version}" is not a release version`);
  return {
    name: 'ops-console',
    version,
    description: 'Installs and runs Ops Console, the local web console for production ops on top of Claude Code',
    homepage: 'https://opsconsole.org',
    repository: { type: 'git', url: 'git+https://github.com/narrowananth/ops-console.git' },
    license: 'MIT',
    type: 'module',
    bin: { 'ops-console': 'bin/ops-console.mjs' },
    files: ['bin', 'README.md'],
    engines: { node: '>=18' },
    publishConfig: { access: 'public', tag: version.includes('-nightly.') ? 'nightly' : 'latest' },
  };
}

export const README = `# ops-console

\`npx ops-console\` installs [Ops Console](https://opsconsole.org) for your user, starts it and opens it.

\`npx ops-console <command>\` runs any \`ops-console\` command, installing the console first when it is missing.
After the first run the \`ops-console\` command is on your PATH and npm is no longer needed.
`;

export async function build(version, out) {
  await mkdir(path.join(out, 'bin'), { recursive: true });
  await writeFile(path.join(out, 'package.json'), `${JSON.stringify(packageJson(version), null, 2)}\n`);
  await writeFile(path.join(out, 'README.md'), README);
  await copyFile(path.join(here, 'launcher.mjs'), path.join(out, 'bin', 'ops-console.mjs'));
  for (const script of ['install.sh', 'install.ps1'])
    await copyFile(path.join(repo, script), path.join(out, 'bin', script));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [version, out] = process.argv.slice(2);
  await build(version, out);
}
