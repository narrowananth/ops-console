# Connections everywhere

**Status:** shipped
**Design:** none. The Connections form loses its Environment control, the Connections list and Session panel lose their
PROD tags and the Session panel its Connections list, and On this Mac loses the kube context PROD switch.

## Problem

A Session reached only the Connections ticked for it, a PR Session only the non-PROD read ones its Repo's `.env` named,
and each Connection carried an Environment (prod, staging, dev, local) whose PROD value marked it everywhere. The operator
wants every credential they saved usable by the agent in any Session, production or not, with the Access Level as the
only limit. Leftover code from the retired Playbooks also stayed: old jobs' step rows and the upgrade notice.

## Behavior

1. Every Session and every run, a chat, a Verification, a Fix and a PR Session alike, starts every Connection whose
   Access Level is not none. A Connection with Access Level none starts in no run.
2. A Session has no `connection_ids`. A create or a PATCH that sends one is refused with `validation_failed`.
3. The Session panel lists no Connections, and the composer has no Connections icon. Typing `#` still opens a menu of
   the Connections, to name one in a message; naming one changes nothing the run reaches.
4. A chat's prompt names every Connection it reaches with its Access Level, and a Firebase Connection's Realtime
   Database address, as before.
5. A Connection has no Environment. The form has no Environment control, the list and the Results show no PROD, STAGING
   or DEV tag, and an `env` sent with a create or a PATCH is dropped.
6. The Action Log has no `is_prod` and no `?is_prod=` filter, and the Terminals dock shows no PROD warning for a
   process's `.env`.
7. A kube context has no PROD mark: no switch on On this Mac, no `PUT /machine/local-tools/kubectl/prod`, and the
   agent's prompt lists contexts by name and note only.
8. An old Verification or Fix shows the skill it followed and no Playbook steps; the Triggers page shows no upgrade
   notice, and `DELETE /triggers/notice` is gone.

## Database

Migration `0062_connections_everywhere` drops `session_connections` and `connections.env`, rebuilds `action_log` without
`is_prod`, and deletes the `prod_kube_contexts` setting. Migration `0063_playbook_leftovers` drops `job_steps`, the
`playbook_name`, `playbook_rules` and `playbook_skills` columns of `reports` and `fixes`, and the
`triggers.migration_notice` and `triggers.playbook_skills` settings.

## Safety

Wider than before. A run reaches every Connection the operator saved with access, production databases included, and a
run steered by text it read, a pull request's included, can query them and write to one whose Access Level allows it.
The Access Level is the only limit ([ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md)).

## Rejected

- **Keep the scope, drop only the label**: the operator wants every saved credential in every Session.
- **Keep the Environment as a plain label**: a label that drives nothing reads as a rule; the operator asked for it gone.

## Seams

- **Run options the fake Agent SDK receives** (backend + SQLite): 1, 2, 4.
- **Connections, Action Log and Local tools routes** (backend + SQLite): 5, 6, 7.
- **Migrations** (store): the Database section.
- **Session panel, composer, Connections form, Local tools** (browser): 3, 5, 6, 7.
