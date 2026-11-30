# Monitor: a Suspicious badge on Alerts that look like attack probes

**Status:** shipped
**Design:** the Monitor table and the Alert header (`design/ops-console.html`), with one small badge and one toolbar chip.

## Problem

The operator asked for malicious logs to be pulled into the Monitor along with every HTTP 400+ log. A Scan already reads
every failing log, so a probe of `/wp-login.php` or a `../../etc/passwd` request is already an Alert. What is missing is a
way to see which Alerts are scanner noise and which are the application failing.

## Behavior

1. An Alert whose route path or log line matches a pattern below carries `suspicious`: the first reason that matches, as
   text. Any other Alert carries `null`. `GET /alerts` and `GET /alerts/:id` both have it. It is computed when the Alert
   is listed, from the route path and the whole log line; nothing is stored.
2. It is a label only. It does not hide, drop, re-rank or change the severity of an Alert, and a Scan reads the same logs
   and writes the same Fingerprint with or without it.
3. The rule, tried in this order, case-insensitive, on the path as written and URL-decoded once and twice (a `+` also
   read as a space; a path that does not decode is read as written):
   - **Path traversal** (route path only): `../`, `..\`, `%2e%2e`, and so `..%2f`.
   - **Known probe path** (route path only), by path segment, not by substring:
     - at any depth: `wp-admin`, `wp-login.php`, `wp-content`, `xmlrpc.php`, `.env` and `.env.*`, `.git`, `.aws`, `.ssh`,
       `.DS_Store`, `phpmyadmin`, `cgi-bin`, `eval-stdin.php`, `jmx-console`;
     - as the first segment only: `pma`, `shell`, `server-status`, `solr`, `boot.ini`;
     - these segments next to each other at any depth: `vendor/phpunit`, `etc/passwd`, `manager/html`.
   - **Injection attempt** (route path and log line):
     - SQL: `' or 1=1` (also `"`), `union select` (also `union all select`), `information_schema`, `sleep(` and
       `pg_sleep(` and `benchmark(` each followed by a digit;
     - script: `<script`, `javascript:`, `onerror=`;
     - JNDI: `${jndi:`, also with text between `${` and `jndi:`;
     - template: `{{7*7}}` (any two numbers);
     - command: `;cat /etc`, `| sh` and `| bash`, `$(` followed by a shell command (`cat`, `ls`, `id`, `whoami`, `uname`,
       `wget`, `curl`, `nc`, `sh`, `bash`, `ping`, `echo`, `sleep`), and a backtick pair around one.
4. These do not match: an ordinary application error, a 401, 403 or 404 on a normal route, the word `admin` alone,
   `/api/admin/users`, `/wp` or `/wp-json/...`, `/api/server-status`, a word such as `union` or `shell` in prose.
5. The Monitor shows a small `Suspicious` badge beside the Route in a table row and beside the severity in the Alert
   header. Its tooltip is the reason.
6. A `Suspicious` chip in the table toolbar keeps only the Alerts that carry the badge. It is kept in the browser like the
   other toolbar choices. The counts on the tier tabs and the line at the right follow the filtered list, as they do for
   the search and the Closed switch.
7. The search matches the word `suspicious`, and the reason, as it matches the route or the Service.

## Settled

- **Err on not matching.** A false badge is noise; a missed one costs nothing because the Alert is read anyway.
- **Traversal and probe paths read the route path only.** A log line such as "Cannot find module ../utils" is an
  application error, not a probe.
- **`sleep(`, `pg_sleep(` and `benchmark(` need a number after the bracket.** A bare `sleep(` appears in application
  messages and code.
- **A command after `$(` or between backticks must be a known shell command.** `$(document)` and a backticked word in a
  message are not probes.
- **No stored flag, no migration.** The rule can change and every Alert follows at the next list.

## Not required

- Burst detection: many 401 or 403 answers from one place.
- A scanner user-agent rule. A log's user agent is not read.
- Blocking, rate limiting or any change to the app the logs come from.
- A rule the operator can edit.

## Safety

No change. The rule reads text the Alert already holds and sends nothing.

## Seams

- **The rule** (backend unit, `backend/test/suspicious.test.ts`): 3, 4.
- **Listed and detail, with severity and Fingerprint unchanged** (backend, over HTTP with the `pup` stand-in): 1, 2.
- **Badge, chip and search** (frontend e2e, API mocked): 5, 6, 7.
