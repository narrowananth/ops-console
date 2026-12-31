import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import config from '../vite.config';

const BACKEND = join(import.meta.dirname, '../../backend/src');

test('the dev server passes every WebSocket route of the daemon on', () => {
  const gateways = readdirSync(BACKEND, { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('-gateway.ts'),
  );
  // Each registers its paths as `hub.route(/^\/area\/…/`.
  const areas = gateways.flatMap((file) =>
    [...readFileSync(join(BACKEND, file), 'utf8').matchAll(/hub\.route\(\/\^\\(\/[\w-]+)/g)].map(([, area]) => area),
  );
  expect(areas).toContain('/server-terminals');
  const { server } = config({ command: 'serve', mode: 'development' });
  for (const area of areas) expect(server?.proxy?.[area ?? ''], area).toMatchObject({ ws: true });
});
