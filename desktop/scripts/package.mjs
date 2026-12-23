// Builds this OS's desktop installers into desktop/out with electron-builder; nothing is published.
//   node scripts/package.mjs [version]
// Signing comes from the environment (src/builder-config.ts); with none set the build is unsigned.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'electron-builder';
import { builderConfig, withoutBlankSigning } from '../src/builder-config.ts';

const desktop = path.resolve(import.meta.dirname, '..');
const version = process.argv[2] ?? JSON.parse(readFileSync(path.join(desktop, '../package.json'), 'utf8')).version;

const built = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: desktop, stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);

// electron-builder reads the signing variables from the environment itself, so blank ones go before it starts.
const env = withoutBlankSigning(process.env);
for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];

await build({ projectDir: desktop, config: builderConfig(env, process.platform, version), publish: 'never' });
