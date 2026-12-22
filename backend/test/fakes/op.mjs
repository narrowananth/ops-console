#!/usr/bin/env node
// 1Password's `op`: --version, whoami, read and inject, answering from a small vault. `FAKE_OP_LOG` names a file each
// run appends its arguments to.
import { appendFileSync } from 'node:fs';

const VAULT = {
  'op://Dev/db/password': 's3cr3t-pass-1',
  'op://Dev/db/user': 'admin-user',
  'op://Dev/key/private': 'line one\nline two',
};
const args = process.argv.slice(2);
if (process.env.FAKE_OP_LOG) appendFileSync(process.env.FAKE_OP_LOG, `${JSON.stringify(args)}\n`);
const account = args.includes('--account') ? args[args.indexOf('--account') + 1] : '';
const fail = (text) => {
  process.stderr.write(`[ERROR] 2026/12/22 10:00:00 ${text}\n`);
  process.exit(1);
};
if (account && account !== 'team.example.com') fail(`no account found for filter "${account}"`);
const read = (reference) => (reference in VAULT ? VAULT[reference] : fail(`"${reference}" isn't an item in any vault`));

if (args[0] === '--version') process.stdout.write('2.30.0\n');
else if (args[0] === 'whoami')
  process.stdout.write(JSON.stringify({ url: 'team.example.com', email: 'ops@example.com' }));
else if (args[0] === 'read') process.stdout.write(read(args.at(-1)));
else if (args[0] === 'inject') {
  let template = '';
  process.stdin.on('data', (chunk) => {
    template += chunk;
  });
  process.stdin.on('end', () => {
    process.stdout.write(template.replace(/\{\{\s*(op:\/\/[^\s}]+)\s*\}\}/g, (_, reference) => read(reference)));
  });
} else fail(`unknown command "${args[0]}"`);
