import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';
import { guestRoute, scopeOf } from '../src/remote/route-scope';

const SRC = path.resolve(import.meta.dirname, '../src');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

/** `guest`: a Guest link's route, which the guard opens to a Guest token only and so to no Paired device. */
type Route = { route: string; scope: unknown; guest: boolean };

/** Every route of every controller in `src`, with the Scope a Paired device needs for it. */
async function routes(): Promise<Route[]> {
  const found: Route[] = [];
  for (const file of sources(SRC).filter((f) => readFileSync(f, 'utf8').includes('@Controller('))) {
    const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    for (const exported of Object.values(module)) {
      if (typeof exported !== 'function' || Reflect.getMetadata(PATH_METADATA, exported) === undefined) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, exported));
      const prototype = exported.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        if (name === 'constructor') continue;
        const handler = prototype[name];
        if (typeof handler !== 'function' || Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod;
        const route = `${RequestMethod[method]} /${base}/${String(Reflect.getMetadata(PATH_METADATA, handler))}`;
        found.push({
          route,
          scope: scopeOf(exported, handler, method === RequestMethod.GET),
          guest: guestRoute(handler),
        });
      }
    }
  }
  return found;
}

describe('route scopes', () => {
  it('has every route name a Scope or Loopback only, so a new one cannot reach Paired devices by accident', async () => {
    const all = await routes();
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter((r) => r.scope === null && !r.guest).map((r) => r.route)).toEqual([]);
  });
});
