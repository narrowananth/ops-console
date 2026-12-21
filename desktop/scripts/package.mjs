// Builds this OS's desktop installers into desktop/out with electron-builder; nothing is published.
//   node scripts/package.mjs [version]
// Signing comes from the environment (src/builder-config.ts); with none set the build is unsigned.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'electron-builder';
import { builderConfig } from '../src/builder-config.ts';

const desktop = path.resolve(import.meta.dirname, '..');
const version = process.argv[2] ?? JSON.parse(readFileSync(path.join(desktop, '../package.json'), 'utf8')).version;

const built = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: desktop, stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);

await build({ projectDir: desktop, config: builderConfig(process.env, process.platform, version), publish: 'never' });
