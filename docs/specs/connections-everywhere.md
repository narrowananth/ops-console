# Connections everywhere

**Status:** shipped
**Design:** none. No screen shows a Connection's Environment or a PROD tag, and the Session panel lists no Connections.

## Problem

A Session reached only the Connections ticked for it, a PR Session only the non-PROD read ones its Repo's `.env` named,
and each Connection carried an Environment (prod, staging, dev, local) whose PROD value marked it everywhere. The operator
wants every credential they saved usable by the agent in any Session, production or not, with the Access Level as the
only limit. Leftover code from the retired Playbooks also stayed: old jobs' step rows and the upgrade notice.

## Behavior

### Reach

1. Every Session and every run, a chat, a Verification, a Fix and a PR Session alike, starts every Connection whose
   Access Level is not none. A Connection with Access Level none starts in no run.
2. A Session has no `connection_ids`. A create or a PATCH that sends one is refused with `validation_failed`.
3. The Session panel lists no Connections, and the composer has no Connections icon. `#` opens the pull request menu
   ([context-chips](context-chips.md)), not Connections: a typed `#name` that is no pick stays plain text and changes
   nothing the run reaches.
4. A change to a Connection's Access Level applies from the next run.
5. A chat in a `repo` or `anonymous` Session is told every Connection it reaches with its Access Level, to only read
   unless the operator asks for a change, and a Firebase Connection's Realtime Database address. It is told to hand rows
   back as Result and Comparison blocks ([10-dev-tools-compare](10-dev-tools-compare.md)), and that it may save fetched
   data as a file in the output folder.

### Each query

6. Before each call to a Connection's MCP tool runs, an Action Log row of kind `query` holds the Connection's name and
   id.
7. The call shows in the Session as a `step` part naming the Connection and its Access Level:
   `mongo-orders (read-only): find`, or `(read-write)` for Access Level `write`.
8. A Connection whose server is down or needs a login when the run starts gets a `step` part,
   `<name> (read-only): is down, skipped` or `needs a login, skipped`, and the run goes on with the others. The part
   rides the streamed message; the finished transcript is Claude Code's own and does not keep it.
9. A write on a Connection with Access Level `read` reaches its server, which runs read-only and refuses it, and the
   Action Log row reads `failed`. A write on one with Access Level `write` runs as any MCP tool call does in the
   Session's Access mode; the console asks nothing of its own.

### No Environment

10. A Connection has no Environment. No Result shows a PROD, STAGING or DEV tag, and an `env` sent with a create or a
    PATCH is dropped.
11. The Action Log has no `is_prod` and no `?is_prod=` filter, and the Terminals dock shows no PROD warning for a
    process's `.env`.
12. A kube context has no PROD mark: no switch on On this Mac, no `PUT /machine/local-tools/kubectl/prod`, and the
    agent's prompt lists the contexts by name and names the current one.

### Playbook leftovers

13. A Verification or Fix shows the Trigger skill it followed and no Playbook steps. There is no
    `DELETE /triggers/notice`.

## Database

Migration `0062_connections_everywhere` drops `session_connections` and `connections.env`, rebuilds `action_log` without
`is_prod`, and deletes the `prod_kube_contexts` setting. Migration `0063_playbook_leftovers` drops `job_steps`, the
`playbook_name`, `playbook_rules` and `playbook_skills` columns of `reports` and `fixes`, and the
`triggers.migration_notice` and `triggers.playbook_skills` settings.

## Safety

A run reaches every Connection the operator saved with access, production databases included, and a run steered by text
it read, a pull request's included, can query them and write to one whose Access Level allows it. The Access Level is
the only limit ([ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md)).

## Rejected

- **Keep the scope, drop only the label**: the operator wants every saved credential in every Session.
- **Keep the Environment as a plain label**: a label that drives nothing reads as a rule; the operator asked for it gone.

## Seams

- **Run options and prompt the fake Agent SDK receives** (backend + SQLite): 1, 2, 4, 5.
- **Queries in a Session** (backend + SQLite over WebSocket, fake MCP servers): 6 to 9.
- **Connections, Action Log and Local tools routes** (backend + SQLite): 10, 11, 12.
- **Migrations** (store): the Database section.
- **Session panel, composer, Local tools, Alert page** (browser): 3, 10, 12, 13.
