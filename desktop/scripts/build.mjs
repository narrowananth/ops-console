// Bundles the desktop app's main process and preload into dist/: Electron runs CommonJS, with `electron` its own.
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'warning',
};

await build({
  ...common,
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.cjs',
  // The CLI's paths read import.meta.url, which a CommonJS bundle has only through this.
  define: { 'import.meta.url': '__opsConsoleImportMetaUrl' },
  banner: { js: "const __opsConsoleImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
});

await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs' });
await build({ ...common, entryPoints: ['src/tunnel-preload.ts'], outfile: 'dist/tunnel-preload.cjs' });
