#!/usr/bin/env node
// 1Password's `op`: read and inject, answering from a small vault. `OP_FAKE_LOG` names a file each
// run appends its arguments to.
import { appendFileSync } from 'node:fs';

const VAULT = {
  'op://Dev/db/password': 's3cr3t-pass-1',
  'op://Dev/db/user': 'admin-user',
  'op://Dev/key/private': 'line one\nline two',
  'op://Dev/odd/password': 'p@ss/w:rd "1" 100%',
  'op://Dev/google/key': JSON.stringify({
    project_id: 'demo',
    client_email: 'reader@demo.iam.example.com',
    private_key: 'k',
  }),
};
const args = process.argv.slice(2);
if (process.env.OP_FAKE_LOG) appendFileSync(process.env.OP_FAKE_LOG, `${JSON.stringify(args)}\n`);
const fail = (text) => {
  process.stderr.write(`[ERROR] 2026/12/22 10:00:00 ${text}\n`);
  process.exit(1);
};
const read = (reference) => (reference in VAULT ? VAULT[reference] : fail(`"${reference}" isn't an item in any vault`));

if (args[0] === 'read') process.stdout.write(read(args.at(-1)));
else if (args[0] === 'inject') {
  let template = '';
  process.stdin.on('data', (chunk) => {
    template += chunk;
  });
  process.stdin.on('end', () => {
    process.stdout.write(template.replace(/\{\{\s*(op:\/\/[^\s}]+)\s*\}\}/g, (_, reference) => read(reference)));
  });
} else fail(`unknown command "${args[0]}"`);
