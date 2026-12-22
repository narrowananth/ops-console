# Environments

**Status:** shipped
**Design:** none. The Environment switcher sits at the top of the sidebar above New Session, laid out like the sidebar's
other controls. Settings gains an Environments tab under Access, next to Remote access. The Session page gains cards
above the composer and two items in its menu. The Guest page is a bare page like the Pair page. The design has none of
these.

## Problem

The operator works on more than one machine: a laptop, a devbox reached over SSH, a WSL distribution on a Windows PC,
another machine running its own console. Each console is an island today. The operator opens a window per machine, can't
hand a task from one agent to a console on another machine, can't move a Session to the machine that has the right
hardware, and can't show a teammate one Session without pairing a whole device.

## Behavior

### This console

1. Every console has an Environment: an id made once per data folder that stays the same across restarts and updates,
   an Environment label, its version, platform, Machine kind and what it can do for other consoles. `GET /environment`
   returns it.
2. The Environment label is the operator's name for it, or else the machine's own name (macOS ComputerName, Linux pretty
   hostname, Windows computer name, else the host name without `.local`). Settings › Environments renames it, and Use
   `<name>` hands it back to the machine's own name. `ops-console environment name <label>` and `--reset` do the same.
3. The Machine kind comes from the host, most specific first: WSL, container, cloud, virtual machine, then laptop,
   desktop or server. Host facts are read in the background and cached; a stale read answers at once while a new one
   runs.

### Linking

4. A Loopback client links another console three ways from Add environment:
   - **SSH host**: a `~/.ssh/config` alias (offered as chips, `Include`s read, wildcard hosts left out) or a typed host,
     with an optional user, port and name. The console runs the operator's own `ssh`, so their keys, agent and config
     apply.
   - **WSL distribution**, on Windows with WSL: picked from `wsl.exe --list`.
   - **Another console**, by the pairing link it made under Remote access, `<address>/pair#code=<secret>`.
5. An SSH or WSL link runs a launch script there. The script finds `ops-console`, installs it at this console's version
   when it is missing and Install is checked, and starts it with `__ssh-helper launch`. The helper prints one marked
   line with the port and the session token. SSH forwards a free loopback port here to that port; WSL 2 forwards it by
   itself. The link reaches that console as a Loopback client, so it holds every Scope.
6. When `ssh` asks for a password or passphrase, its askpass hands the prompt to the daemon. The link shows Needs a
   password, and the switcher counts it. The operator answers in the Add dialog, in the Settings row or in the bar above
   the page. The answer is used once and never written down. Cancel fails that try.
7. A Console link pairs with the pairing link's code and keeps the Device token it gets as the Link token, in the
   Keychain under `environment-link:<id>`, never in the database. The other console lists it as a Paired device of kind
   `console`. If that console requires approval, the link waits as Waiting for approval and shows the Verification code to
   check there.
8. A link moves through Connecting, Connected, Waiting for approval, Needs a password, Disconnected and Failed. A
   connected link checks the other console every 15 s. One that drops tries again with backoff from 1 s to a minute. A
   failure retrying can't fix (Ops Console missing with Install off, `ssh` missing, host key refused) stays Failed with
   its reason until Reconnect.
9. Links connect in the background after the daemon starts, so a slow SSH host never holds up the start.
10. A link that runs another version shows `runs <version>`. Update asks that console to update to this one's version
    through its own update route, once no run is going there; the link follows the restart. While a console updates,
    `__ssh-helper launch` answers `updating` (the update marker) and the linking console waits.
11. Unlink ends a link. A Console link signs itself out there first; if the other console doesn't answer, the link
    still ends here and the operator can Revoke it there. The tunnel closes. A console started over SSH or in WSL
    keeps running. Delegated tasks there show as Lost.

### The switcher

12. The Environment switcher at the top of the sidebar names the environment this tab shows. Its menu lists this
    console, then every link with its state, an Update item for each outdated one, Add environment… and Manage
    environments. Only connected links can be picked. `mod+shift+h` opens it; `composer.cycleHost` (no default key)
    shows the next connected one, round to this console again.
13. Picking a Linked environment reloads the tab on its Sessions page. Every API call then goes through
    `/api/environments/<id>/proxy/…` and every socket (events, terminals, the Browser panel, the Inspector) through
    `/environments/<id>/socket/…`. This console sends the link's own credential, never the browser's. Each tab picks
    its own environment; a new tab starts on this console.
14. While a tab shows a Linked environment, a bar above the page names it, says when it is not connected, and offers
    Back to `<this console>`. This console's own health and links are still read locally, so the switcher keeps
    working even when that console is down.
15. A Paired device reaches one console: it has no switcher, its Environments tab says to link from the console's own
    machine, and the environment routes refuse it.

### Across environments

16. **Delegated task.** An agent's `delegate_task` starts a Session in one of the Linked environment's Repos (named by
    name, path or Git URL; exactly one must match) with the task and a note of who asked. The Session there runs at no
    more than the calling Session's Access mode, carried in `ops-console-access-limit`. This console reads each task
    that is still going every few seconds and keeps its state (Working, Waiting on you, Done, Failed, Lost), its newest
    reply and any question. Its card in the Session shows them. While it waits, the card has a reply box. Stop ends it
    as Failed, and Open there shows that console on the task's Session.
17. **Environment tools.** An agent may call `read_environment`, `list_repos`, `list_sessions`, `read_session`,
    `send_message` and `stop_session` on a Linked environment through `environment_call`. Read tools need `read` there;
    `send_message` and `stop_session` need `sessions`. A Console link below every Scope reaches only the Sessions it
    started there (Linked-environment fencing). At most 4 forwarded calls per link run at once; the rest get
    `rate_limited`.
18. **Link request.** `request_environment_link` puts a card in the Session with the agent's reason and an optional host.
    The operator links a machine there (Add environment opens with that host), picks one already connected, or declines.
    The agent's call waits for the answer.
19. **Machine handoff.** Move to another machine, in a Repo Session's menu, lists connected links that take handoffs.
    The branch and its uncommitted work travel as a git bundle, with the uncommitted tree as a commit on top that is
    never committed here. The conversation goes as a note the new Session opens with, newest turns kept up to 48,000
    characters. The receiving console finds its own checkout by the Repo's origin URL, lands the branch (with a suffix
    if the name is taken), and opens a Session at no more than the sender's Access mode. The Session here stays, with a
    note of where it went. A bundle over 200 MB is refused.
20. Every call that changes something on another console, or that an agent makes about one, writes an Action Log row
    first.

### Guest links

21. Share with a guest, in the Session menu, makes a Guest link. It needs Remote access on and uses its first address:
    `<address>/guest#guest=<token>`. The link shows once, with Copy. It lives 24 hours. End link revokes it at once.
22. The Guest token is the share id signed with a key made once per data folder. It is never stored, so a copy of the
    database names no working link. The auth middleware accepts it as `Authorization: Guest <token>` on `/api/guest`
    only, on either port, and every other route refuses a guest.
23. The Guest page needs no pairing. It moves the token from the fragment into the tab's storage, shows the Session's
    title, whether it is working, when the link ends and its newest 200 turns, secrets masked, and reads them again
    every 3 s. A revoked or expired link says so and stops reading.
24. A guest proposes a message with their name, the text and up to 3 images (PNG, JPEG, GIF or WebP, 5 MB each). The
    images are typed by their first bytes, whatever their names say. A name that is a network path or a URL is
    refused; a path is cut to its last segment. At most 20 proposals wait per link. Each shows as a card in the Session:
    Send posts it as the operator's message, `<name> (guest) proposed:`, with its images attached; Dismiss drops it.

### Remote open targets

25. For a folder on an SSH or WSL environment, the console builds `vscode://`, `cursor://` and `windsurf://` links that
    open it in an editor here through Remote-SSH or Remote-WSL. While the tab shows such an environment, the Session
    panel lists Open in VS Code, Open in Cursor and Open in Windsurf in place of Open in VS Code and the folder button.
    The Open in editor shortcut follows the picked editor, and a file named in a reply or the Diff panel opens the same
    way, at its line.

## Settled

- **Environment id**: random, kept in the `settings` table under `environment` with the operator's label, made once per
  data folder; never derived from the host.
- **Link credential**: SSH and WSL links hold the other console's session token in memory only, read anew at each
  launch. A Console link holds a Link token in the Keychain.
- **Switch target per tab**: kept in `sessionStorage`; a reload keeps it, a new tab does not.
- **Switching reloads the page**: every query, socket and address belongs to one environment, so the page loads afresh
  instead of swapping caches.
- **Access limit**: a forwarded call runs at the lower of the calling Session's Access mode and what the other console
  allows.
- **Guest links need Remote access**: the guest reaches the console through the Remote port; with it off, making a link
  is refused with `invalid_state`.
- **Keys**: `composer.host` is `mod+shift+h` (`!terminalFocus`); `composer.cycleHost` has no default.

## Not required

- **One merged Session list across environments**: the switcher shows one environment per tab.
- **Pinned runtime download with resume**: the launch script uses the installer as it is.
- **Approving a link from the linking side**: approval stays with someone at the other console (ADR 0003).
- **Guests sending without the operator**: every proposal waits for Send.
- **A guest's live stream**: the page polls every 3 s.

## Safety

The agent gains the Environment tools. It may delegate work to a Linked environment, read and message Sessions there,
and ask the operator to link a machine. It never links one itself. A call never runs above the calling Session's Access
mode, a Link below every Scope changes only what it started, and each change writes an Action Log row first. A PROD
Connection on the other console keeps that console's own rules. SSH passwords go from the operator to `ssh` once and are
never stored or shown to the agent. Guest views mask stored secrets like every other view (ADR 0004).

## Database

```sql
ALTER TABLE paired_devices ADD kind text DEFAULT 'browser' NOT NULL; -- 'browser', or 'console' for another console's Link
CREATE TABLE linked_environments (
  id text PRIMARY KEY NOT NULL,
  kind text NOT NULL,              -- console | ssh | wsl
  label text NOT NULL,
  target text NOT NULL,            -- JSON LinkTarget
  remote_id text,                  -- the other console's Environment id, once it answered
  remote_version text,
  machine_kind text,
  platform text,
  capabilities text DEFAULT '[]' NOT NULL,
  scopes text DEFAULT '[]' NOT NULL,
  remote_device_id text,           -- this link's Paired device id there, for a Console link
  created_at text NOT NULL,
  last_connected_at text
);
CREATE TABLE delegated_tasks (
  id text PRIMARY KEY NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  environment_id text NOT NULL,
  remote_session_id text NOT NULL,
  repo text NOT NULL,
  task text NOT NULL,
  state text NOT NULL,
  last_reply text,
  question text,
  told_state text,                 -- the state the Session here was last told, so each change reaches it once
  created_at text NOT NULL,
  updated_at text NOT NULL
);
CREATE INDEX delegated_tasks_session_idx ON delegated_tasks (session_id);
CREATE TABLE link_delegations (    -- on the receiving console: which Link started which Session
  session_id text PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  device_id text NOT NULL,
  created_at text NOT NULL
);
CREATE TABLE link_requests (
  id text PRIMARY KEY NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  reason text NOT NULL,
  kind text,
  host text,
  state text NOT NULL,             -- asked | linked | declined
  environment_id text,
  created_at text NOT NULL
);
CREATE TABLE guest_shares (
  id text PRIMARY KEY NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  created_at text NOT NULL,
  expires_at text NOT NULL,
  revoked_at text
);
CREATE TABLE guest_proposals (
  id text PRIMARY KEY NOT NULL,
  share_id text NOT NULL REFERENCES guest_shares(id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  name text NOT NULL,
  text text NOT NULL,
  attachments text DEFAULT '[]' NOT NULL, -- JSON: name, type, size, path in the data folder
  state text NOT NULL,             -- pending | sent | dismissed
  created_at text NOT NULL
);
CREATE INDEX guest_proposals_session_idx ON guest_proposals (session_id);
```

Existing Paired devices become `browser`.

## API

### Common

`Environment`, `LinkedEnvironment`, `DelegatedTask`, `LinkRequest`, `GuestShare`, `GuestView` and `GuestProposal` are
the shared schemas of the same names. Every route below is Loopback only unless it names a Scope or the Guest token.

| Status | Error code             | When                                                                 |
| ------ | ---------------------- | -------------------------------------------------------------------- |
| 404    | `not_found`            | No such link, task, request, share or proposal                       |
| 409    | `invalid_state`        | Link not connected; Guest link with Remote access off                |
| 429    | `rate_limited`         | More than 4 forwarded calls on one link; 20 proposals already waiting |
| 400    | `attachment_refused`   | A guest image that is not an image, is too large, or names a path    |
| 401    | `guest_link_invalid`   | A Guest token wrong, expired or revoked                              |
| 403    | `guest_link_invalid`   | A guest calling any route but its own                                |

### This console

- `GET /environment`, `PATCH /environment` `{ label: string | null }`.

### Linked environments

- `GET /environments`, `GET /environments/options`, `POST /environments` (`CreateLink`), `GET|PATCH|DELETE
  /environments/:id`, `POST /environments/:id/reconnect`, `POST|DELETE /environments/:id/password`,
  `POST /environments/:id/update`.
- `ALL /environments/:id/proxy/*path`: the call on that console, with the link's credential.
- Socket `/environments/:id/socket/<path>`: that console's socket at `<path>`.

### Answered for another console

- `POST /delegations` (`sessions`), `POST /environment-tools/:tool` (`read` or `sessions` by tool), `POST /handoffs`
  (`sessions`; body is the git bundle, `ops-console-handoff` header the base64 manifest).

### A Session's environment cards

- `GET /sessions/:id/delegated-tasks`, `POST /delegated-tasks/:id/reply` `{ text }`, `POST /delegated-tasks/:id/cancel`.
- `GET /sessions/:id/link-requests`, `POST /link-requests/:id` `{ environment_id: string | null }`.
- `POST /sessions/:id/machine-handoff` `{ environment_id }` → `{ environment_id, remote_session_id }`.
- `GET|POST /sessions/:id/guest-shares`, `DELETE /guest-shares/:id`, `GET /sessions/:id/guest-proposals`,
  `POST /guest-proposals/:id/send`, `POST /guest-proposals/:id/dismiss`.

### Guest

- `GET /guest` → `GuestView`; `POST /guest/proposals` `{ name, text, attachments: [{ name, data }] }` (Guest token;
  body up to 24 MB).

### WebSocket

Server to client: `environment.changed` `{ id, state }` and `guest_proposal.changed` `{ id, session_id }` (Loopback
clients only), `environment.renamed` `{ id, label }`, `link_request.changed` `{ id, session_id, state }`,
`delegated_task.changed` `{ id, session_id, state }`.

## UI

- **Environment switcher**, top of the sidebar: this console's Machine icon and label, or the shown link's state dot
  and label; `N waiting` while links need a password. Collapsed, it is an icon.
- **Showing bar**, above the page while a tab shows a Linked environment, with Back to `<this console>`.
- **Password bar**, above the page while a link waits for a password and no dialog is open.
- **Add environment** dialog: SSH host, WSL distribution (disabled off Windows), Another console; then it follows the
  link through Connecting, the Verification code, the password prompt or the error, with Try again and Open.
- **Settings › Environments**: This console (label with Rename and Use `<name>`, machine, id, what it can do) and Linked
  environments (state, where, platform, version, Scopes, addresses, last connected, error; Open, Update, Reconnect,
  Rename, Unlink with a confirm). Empty: "No Linked environments". `?add=ssh|wsl|console` opens Add environment, as the
  Desktop app's File menu does.
- **Session cards**, above the composer: Link request, Delegated task, guest proposal.
- **Session menu**: Share with a guest… (the Guest links dialog: New Guest link, Copy, live links with End link) and,
  for a Repo Session, Move to another machine… (disabled until a connected link takes handoffs).
- **Guest page** at `/guest`: the title, Working, Shared until, the conversation, and the propose form.
- **CLI**: `ops-console environment [name <label>|--reset] [link ssh|wsl|console <target>] [reconnect|unlink <id>]`.
- **Desktop**: File › Link SSH Host…, Link WSL Distribution… (Windows), Link Another Console…, Environments….

## Rejected

- **A console daemon per machine reached only through Remote access**: no route to a devbox behind SSH, and no way to
  start one.
- **One Session list merged across environments**: every query and socket would need an environment key; a tab per
  environment keeps them apart.
- **Storing SSH passwords**: the operator's keys and agent are the long-lived credential; a password is typed once.
- **Guest links through a hosted tunnel**: out of scope (hosted T3 Connect); Remote access already reaches the
  operator's network or tailnet.
- **Guest proposals sent at once**: the guest is not the operator; the operator sends each one.

## Glossary

- **Environment**, **Environment label**, **Machine kind**, **Linked environment**, **Console link**, **Link token**,
  **Environment switcher**, **Delegated task**, **Environment tools**, **Linked-environment fencing**, **Link request**,
  **Machine handoff**, **Guest link**, **Guest token**, **Guest proposal**.

## ADR

- **ADR 0003, rewritten in place**: the server still listens on loopback by default. A Linked environment reaches
  another console through an SSH tunnel, WSL's loopback forwarding or a Console link's Paired device. A guest reaches
  one Session through the Remote port with a Guest token.
