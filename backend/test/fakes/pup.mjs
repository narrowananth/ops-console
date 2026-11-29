#!/usr/bin/env node
// `pup logs aggregate | search` over raw logs a test wrote.
//
// PUP_FAKE_STATE: a JSON file { logs: [{ at: ms, id, env?, service?, status?, method?, path?, message }] }.
//
// Queries are read as Datadog reads the terms the console writes: `env:x`, `service:x`, `-env:*`, `service:*`,
// `@http.status_code:>=400`, `@http.status_code:(500 OR 503)`, `-@http.status_code:[400 TO 499]`, `@http.method:GET`
// and `@http.url_details.path:/orders/*`, all of them ANDed. Buckets come busiest first; a log with no value for the
// group-by facet falls in a bucket whose value is null.
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const flag = (name) => {
  const joined = args.find((arg) => arg.startsWith(`--${name}=`));
  if (joined !== undefined) return joined.slice(name.length + 3);
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const [product, command] = args;
if (product !== 'logs') process.exit(2);
const { logs } = JSON.parse(readFileSync(process.env.PUP_FAKE_STATE, 'utf8'));

const facetOf = (log, attribute) =>
  ({
    env: log.env,
    service: log.service,
    '@http.status_code': log.status,
    '@http.method': log.method,
    '@http.url_details.path': log.path,
  })[attribute];

function accepts(want, have) {
  if (want === '*') return have !== undefined;
  if (have === undefined) return false;
  const bound = /^(>=|<=|>|<)(\d+)$/.exec(want);
  if (bound) {
    const [, op, limit] = bound;
    return { '>=': have >= +limit, '<=': have <= +limit, '>': have > +limit, '<': have < +limit }[op];
  }
  const range = /^\[(\d+) TO (\d+)\]$/.exec(want);
  if (range) return have >= +range[1] && have <= +range[2];
  const any = /^\((.*)\)$/.exec(want);
  if (any) return any[1].split(' OR ').some((one) => accepts(one, have));
  return new RegExp(`^${want.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`).test(String(have));
}

const terms = [...flag('query').matchAll(/(-?)(@?[\w.]+):(\([^)]*\)|\[[^\]]*\]|\S+)/g)].map(
  ([, minus, attribute, want]) => ({ negated: minus === '-', attribute, want }),
);
const matching = logs
  .filter((log) => terms.every(({ negated, attribute, want }) => accepts(want, facetOf(log, attribute)) !== negated))
  .sort((a, b) => b.at - a.at);

const hours = /^(\d+)([hd])$/.exec(flag('from') ?? '24h');
const from = Date.now() - Number(hours[1]) * (hours[2] === 'd' ? 24 : 1) * 3_600_000;
const inWindow = matching.filter((log) => log.at >= from);

if (command === 'aggregate') {
  const by = flag('group-by');
  const counts = new Map();
  for (const log of inWindow) {
    const key = JSON.stringify(facetOf(log, by) ?? null);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const buckets = [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => ({ by: { [by]: JSON.parse(key) }, computes: { c0: count } }));
  process.stdout.write(JSON.stringify({ data: { buckets } }));
} else if (command === 'search') {
  const data = inWindow.slice(0, Number(flag('limit') ?? 10)).map((log) => ({
    id: log.id,
    attributes: {
      timestamp: new Date(log.at).toISOString(),
      status: log.level ?? 'error',
      message: log.message,
      tags: [...(log.env ? [`env:${log.env}`] : []), ...(log.service ? [`service:${log.service}`] : [])],
      attributes: {
        http: {
          status_code: log.status,
          method: log.method,
          url_details: log.path ? { path: log.path } : undefined,
        },
      },
    },
  }));
  process.stdout.write(JSON.stringify({ data }));
} else process.exit(2);
