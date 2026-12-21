# Session groups

**Status:** shipped
**Design:** none. Group headings sit inside the Sessions inbox sections of `design/ops-console-sidebar.html`, as t3code's
thread groups sit in its sidebar (`docs/user/thread-sidebar.md`, Thread groups).

## Problem

Work with one goal often spans several Sessions: a change across three Repos, a fix and its follow-up, the Sessions an
agent spawned for one request. The inbox lists each Session on its own, sorted by section and time, so the ones that
belong together scatter between unrelated rows. t3code keeps them together with thread groups: a named group across
projects, with its own heading, menu and rules. Ops Console has nothing like it.

## Behavior

Groups

1. A **Session group** keeps Sessions with a shared goal together in the inbox. Its Sessions can be in different Repos,
   or in none. A Session is in at most one group.
2. A group has a name (up to 80 characters), an optional icon (an emoji or a short mark) and a place among groups. It
   lives while it has Sessions: the last one to leave, by Remove from group, Move to group or Delete, removes it.
3. Settings › Sessions has a **Session groups** switch for this console, on by default. Off, every Session lists on its
   own, the menus offer no group action, and agents get no group tools. The groups are kept and show again when it is
   turned back on.

Joining and leaving

4. A row's menu offers **Add to group…**, or **Move to group…** and **Remove from group** for a grouped Session. The
   dialog lists the groups that still have an open (not settled) Session, each with its count, and a field for a new
   group's name. Typing a listed group's name joins it; any other name, a settled group's included, makes a new group.
5. A Session that joins goes last in the group. Dropping a dragged row on a group's heading adds it to the group;
   dropping it between a group's rows puts it there; dropping a grouped row among ungrouped rows of a section takes it
   out of its group.
6. **Snoozed groups**: a Session that joins a group whose open Sessions are all snoozed is snoozed with them until the
   latest of their wake times, unless it waits on the operator (a question or an Approval). Settled and archived
   Sessions do not count.
7. A Session another one starts joins the starter's group: each Session `spawn_sessions` starts, and a fork. A starter
   in no group makes a new group named after its title, and both join. A Session taken out of a group stays out; its
   next started Session makes a new group with it.
8. **New Session in group** (the group's menu) opens the New Session form with "Joins the group <name> when it starts".
   The operator picks the Repo and branch, or no Repo, as for any Session, and the Session starts in the group.

In the inbox

9. In each section a group with Sessions there shows a heading, groups first in their order, then the ungrouped rows. A
   group with Sessions in several sections has a heading in each.
10. A group's Sessions list in the group's order, the first one first. A grouped Session whose run is going stays with
    its group in Active or Pinned, even with the Working section on, and the group does not move while its Sessions
    run, ask or finish.
11. The heading folds the group. Groups in Snoozed and Settled start folded. This browser remembers each group's fold
    in each section. A folded group shows its most urgent status in place of its count: "needs you" when one of its
    Sessions waits on the operator or failed, else "working" when one runs. The open Session stays visible in a folded
    group.
12. Dragging a heading onto another group's heading moves the group to just after it, or first when that one is first.
13. The heading's menu: New Session in group, **Edit group…** (name and icon), **Pin group** or, in Pinned, **Unpin
    group** (every pinned Session of the group, in other sections too), **Settle group** (those that can settle; a
    running or waiting one stays) or, in Settled, **Reopen group**, **Snooze group** with the snooze presets or, in
    Snoozed, **Wake group**, and **Ungroup** (its Sessions list on their own; the group goes). Group actions show one
    toast with Undo for every Session they changed.
14. In Settled, a group lists 10 Sessions at a time with Show more; its count reads `10+` while more are below.

Agents

15. An agent in the operator's chat has four console tools while groups are on: `list_session_groups` (every group with
    its Sessions' id, title, Repo, state, settled and snoozed, then up to 50 open ungrouped Sessions, and this Session's
    id and group), `group_sessions` (Session ids and a `group_id`, or a `name` and optional `icon`; the same name rule as
    4), `ungroup_sessions` and `edit_session_group` (name, icon). The three that change groups write an Action Log row
    before they run.

## Settled

- **Order**: groups by `position`, lowest first; Sessions in a group by `group_order`, lowest first. A move takes the
  midpoint of its neighbours, as Pinned order does.
- **Sections from columns**: a Session's section is worked out as before (session-lifecycle); a grouped Session that
  would list under Working lists in Active.
- **Guards from t3code**: a name joins only a listed group (one with an open Session); a settled group's name makes a
  separate group; a Session waiting on the operator is not snoozed by joining a snoozed group; an archived Session takes
  no group change. No others.
- **The setting** is one switch for the console, as t3code's per-machine Labs switch; the fold is per browser, as
  t3code's per-device fold.
- **Defaults**: on. t3code ships the switch off in Labs; the operator asked for groups.

## Not required

- **Groups across machines**: Ops Console runs one daemon; linked machines are their own spec.
- **Mobile's long-press menus**: no mobile apps.
- **Selecting several rows and adding them at once**: the inbox has no multi-select; each row's menu, a drag, or an
  agent's `group_sessions` with several ids does it.
- **Rows showing only what differs within a group** (t3code's mobile rows): the web rows already show Repo, branch and
  model.

## Safety

No change to what a run may do. The group tools read and write only the console's own group columns.

## Database

Migration 0090:

```sql
CREATE TABLE session_groups (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,
  icon text,
  position real NOT NULL,
  created_at text NOT NULL
);
ALTER TABLE sessions ADD group_id text REFERENCES session_groups(id) ON DELETE set null;
ALTER TABLE sessions ADD group_order real;
CREATE INDEX sessions_group_idx ON sessions (group_id);
```

Settings key `session_groups`: `{ "enabled": true }`.

## API

`Session` gains `group_id` (null for none) and `group_order`. `SessionGroup`:
`{ id, name, icon, position, created_at, sessions, open }` (`sessions`: not archived; `open`: neither settled nor
archived).

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | no such group, Session, or `after_id` in the group |
| 409 | `invalid_state` | the Session is archived |
| 400 | `validation_failed` | a bad body |

- `GET /session-groups`: `{ data: SessionGroup[], meta: { enabled } }`, in order.
- `POST /session-groups`: `{ name, icon?, session_ids? }`, 201 with the group.
- `PATCH /session-groups/:id`: `{ name?, icon?, after_id? }`.
- `DELETE /session-groups/:id`: Ungroup, 204.
- `PUT /sessions/:id/group`: `{ group_id, after_id? }` or `{ name, icon? }`; answers the Session.
- `DELETE /sessions/:id/group`: Remove from group; answers the Session.
- `POST /sessions` takes `group_id` for New Session in group.
- WebSocket `session_group.changed` `{ group_id }` when a group is made, edited, moved or removed.

## UI

As in Behavior: headings in the sections, the Add to group dialog, the Edit group dialog, the heading menu, the
Settings › Sessions switch. Loading and error states follow the inbox's.

## Rejected

- **A group per Repo** (t3code's "boring sidebar"): the Repo filter does that already.
- **Groups as a section of their own**: t3code keeps a group in the section of each of its threads, so a settled thread
  still settles.

## Glossary

- **Session group**: Sessions with a shared goal kept together in the inbox under one heading, across Repos.

## ADR

None.

## Seams

- **Backend + SQLite** (`backend/test/session-groups.test.ts`): 2, 4, 6, 7, 8, 12 (move), 15, and the switch.
- **Browser** (`frontend/e2e/session-groups.spec.ts`): 4, 5 (menu path), 8, 9, 10, 11, 13 (Ungroup), 14.

## Out of scope

- Linked machines' groups: `linked-machines`.
