import path from 'node:path';
import type { Plugin } from 'vite';
import { licenseManifest } from '../scripts/third-party-licenses.mjs';

/** `THIRD_PARTY_LICENSES_PATH` in shared; the config loads no workspace source. */
const FILE = 'third-party-licenses.json';

/**
 * Writes the open-source packages the console ships, with their notices, beside the built UI; the dev server answers
 * the same list. Settings › Open-source licenses reads it.
 */
export function thirdPartyLicenses(): Plugin {
  const repo = path.resolve(import.meta.dirname, '..');
  return {
    name: 'ops-console-third-party-licenses',
    configureServer(server) {
      server.middlewares.use(`/${FILE}`, (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(licenseManifest(repo)));
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: FILE,
        source: JSON.stringify(licenseManifest(repo)),
      });
    },
  };
}
