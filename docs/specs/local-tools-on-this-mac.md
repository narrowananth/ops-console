# Local tools on this Mac

**Status:** shipped
**Unverified:** `hashicorp/tap/terraform` installs from a Mac with the tap not yet added; the other formulas and the `gcloud-cli` cask were found in Homebrew's local data.
**Design:** a section "On this Mac" on the Connections page (`design/ops-console.html`), under the databases, as plain rows. No new page.

## Problem

A developer's Mac already has Docker, Kubernetes contexts, Helm and Terraform set up, with their own logins. The operator
wants a Session to use them with no setup in the console, as their own terminal does. Today a Session can run `docker` or
`kubectl` in the Run sandbox, but it does not know what is there, and the console asks nothing about what a command changes:
`kubectl delete` and `docker ps` look the same to it.

## Behavior

### Finding the tools

1. The daemon looks for these Local tools on the operator's login PATH: `docker`, `kubectl`, `helm`, `terraform`, `tofu`,
   `aws`, `gcloud`, `az`. It looks at start and when the operator presses Refresh. A tool that is not installed is listed as
   not found, never as an error.
2. For each tool found it reads one fact with the tool's own command, with an 8-second limit, all tools at once:
   - Docker: its version, the current context and whether the daemon answers. A Docker that is installed but stopped reads
     "installed, not running".
   - kubectl: the names of its contexts and which is current, from `kubectl config get-contexts`: the context, cluster and
     namespace names only. The console never reads `~/.kube/config` itself and shows no user, token or certificate.
   - Helm, Terraform, OpenTofu, `gcloud`, `az`: the version line.
   - AWS: the profile names the AWS Connector already lists.
3. The answer is kept in memory, never in the database. Nothing is signed in and nothing is stored in the Keychain.
4. `GET /machine/local-tools` returns the list. `POST /machine/local-tools/refresh` runs the check again and returns it.

### Showing them

5. Connections shows "On this Mac" under the databases: always the same eight rows, in a fixed order, then the programs Connectors use ([connector-programs-on-this-mac](connector-programs-on-this-mac.md)). An installed tool
   shows its name, version and facts (Docker's context and state, the kube contexts with the current one marked). A tool that
   is not installed shows "Not installed" and an Install button. "Sync" beside the title looks again; "Install N missing"
   beside it, when any are missing, installs them all.

### Installing

5a. Install runs Homebrew for the tool: Docker `docker` and `colima` (the CLI and a VM runtime that needs no admin prompt),
    kubectl `kubernetes-cli`, Helm `helm`, Terraform `hashicorp/tap/terraform` (Homebrew's own list has no Terraform), OpenTofu
    `opentofu`, AWS `awscli`, `gcloud` the `gcloud-cli` cask, `az` `azure-cli`. The command is fixed per tool; the operator's click is
    the approval, as for the Connectors that install their CLI on Connect, and the agent has no tool to start it.
5b. `POST /machine/local-tools/install` takes `{ ids }`, 1 to 8 of the tool ids, answers 202 with the list at once and
    installs one tool at a time in the background. A row being installed shows a spinner and "Installing…" and the list
    reads again every 3 seconds until none is. A finished install looks at that tool again and shows what it found. A
    failed one shows "install failed: <reason>" on its row until the next try or Sync. A second request while one runs is
    refused with `invalid_state`, and an id that is already installed is skipped.
5c. Homebrew missing is refused with "Homebrew is missing: install it from brew.sh", and nothing runs. A tool installed
    this way that is stopped (Docker without `colima start`) reads "installed, not running", as in 2.

### Telling the agent

6. A Session's own runs (the operator's messages) get a short note in the system prompt when at least one tool is found:
   which tools exist, Docker's context and state, the kube contexts and which is current with the PROD ones named (13), and
   the rule in 8. A job the
   console starts and a pull request's Session get the note without the kube contexts.

### Command classes

7. The console sorts a Bash command of `docker`, `kubectl`, `helm`, `terraform` or `tofu` into one of three classes, by
   its words, before it runs. A command is split at `|`, `&&`, `||`, `;` and new lines, and each part is classed; the
   command takes the most severe class. A part that wraps another command (`sh -c`, `$(…)`, backticks, `xargs`, `watch`)
   that holds one of these tools is classed destructive unless it is empty of them.
   - **Read** runs, with no question of its own. The Access mode's usual question for Bash still applies.
   - **Write** raises an Approval in every Access mode but `full`, where it runs at once.
   - **Destructive**, and any command the lists do not name, raises an Approval in every Access mode, `full` included.
8. The lists, by tool:
   - Docker, read: `ps`, `images`, `logs`, `inspect`, `info`, `version`, `stats`, `top`, `port`, `diff`, `history`, `search`,
     `events`, `context ls|show|inspect`, `image ls|inspect|history`, `container ls|inspect|logs|top|stats|port|diff`,
     `network ls|inspect`, `volume ls|inspect`, `system df|info`, `manifest inspect`, `compose ps|logs|config|ls|images|top|version`.
     Write: `run`, `exec`, `start`, `stop`, `restart`, `pause`, `unpause`, `build`, `pull`, `push`, `tag`, `cp`, `create`,
     `login`, `compose up|build|pull|push|start|stop|restart|exec|run`. Destructive: `rm`, `rmi`, `kill`, any `prune`, `volume rm`, `network rm`,
     `image rm`, `container rm`, `compose down|rm`, `context rm`, `system prune`.
   - kubectl, read: `get`, `describe`, `logs`, `top`, `explain`, `api-resources`, `api-versions`, `version`, `cluster-info`,
     `events`, `diff`, `wait`, `auth can-i`, `rollout status|history`, `config view|get-contexts|current-context|get-clusters`.
     Write: `apply`, `create`, `patch`, `label`, `annotate`, `scale`, `set`, `expose`, `run`, `exec`, `cp`, `edit`, `autoscale`,
     `cordon`, `uncordon`, `taint`, `port-forward`, `attach`, `debug`, `replace`, `rollout restart|pause|resume`,
     `config use-context|set-context|set`. Destructive: `delete`, `drain`, `rollout undo`, `replace --force`, `config delete-*`.
   - Helm, read: `list`, `ls`, `status`, `get`, `show`, `search`, `template`, `lint`, `history`, `version`, `env`,
     `repo list`, `plugin list`. Write: `install`, `upgrade`, `pull`, `package`, `dependency`, `repo add|update|remove`.
     Destructive: `uninstall`, `delete`, `rollback`.
   - Terraform and OpenTofu, read: `version`, `validate`, `plan`, `show`, `output`, `providers`, `graph`, `fmt`, `init`, `get`,
     `state list|show`, `workspace list|show`. Write: `import`, `taint`, `untaint`, `refresh`, `workspace new|select`,
     `state mv|pull|push`. Destructive: `apply`, `destroy`, `state rm`, `force-unlock`, `workspace delete`.
9. An Approval for such a command names the tool and the command as typed, capped in length, and for kubectl, Helm and
   Terraform the current context or workspace when the console can tell, with Approve and Deny as for any command. Each
   command that is not a read writes an Action Log row before it runs. Deny tells the agent the operator denied it and not
   to retry another way.
10. A job the console starts (a Verification, a Fix) and a pull request's Session refuse a `kubectl`, `helm`, `terraform` or
    `tofu` command of the write or destructive class before it runs, as they reach no other classed service. Their `docker`
    commands are left as they are, since a test run starts containers on this Mac.
11. What must not regress: Sessions on a Mac with none of these tools (no section rows but "not found", no note in the prompt),
    the Approvals of PROD database writes and commands, the AWS Connector's profiles, the Run sandbox.

### PROD contexts

12. The operator marks a Kubernetes context PROD on the kubectl tile of "On this Mac": each context chip has a toggle, and a
    marked one shows a red PROD tag. `PUT /machine/local-tools/kubectl/prod` with `{ context, prod }` marks or unmarks it. The
    marked names are kept in the settings (`prod_kube_contexts`), so they survive a restart, and each kubectl item in the list
    says `prod`.
13. The note of 6 names a marked context: `prod-cluster (PROD: changes always ask)`.
14. A `kubectl` or `helm` command of the write or destructive class, from an operator's Session, has a target context: the
    one its `--context X` or `--context=X` (kubectl), or `--kube-context X` or `--kube-context=X` (Helm), names in that part of
    the command, else the context kubectl uses at that moment (Settled). A target marked PROD raises a PROD write Approval in every Access
    mode, `full` included, with the summary `PROD write on <context>: <command>` (the command capped in length), in place of
    the question of 7. Its Action Log row is a PROD row, written before the command runs. Deny tells the agent the operator
    denied it and not to retry. In a chain each part has its own target, and the first marked one asks.
15. A read runs as before on a marked context. A target the console cannot tell (no flag, and neither kubectl nor the last scan
    gives the current context) and a part that wraps another command (`sh -c`, `xargs`) ask as 7 says, with no PROD Approval. Jobs and
    pull request Sessions refuse such a command before this step (10).

## Settled

- **Found, not connected.** The tools use the operator's own logins, so there is nothing to connect. The console finds
  them and says what they reach. This is the "default connect" the operator asked for.
- **The tool's own command, not its config file.** `kubectl config get-contexts` prints names. Reading `~/.kube/config`
  would put tokens and certificates in the daemon's hands for no reason.
- **Unlisted is destructive.** As for Notion and Render: a new subcommand asks until the list names it.
- **Read runs.** `kubectl get secret` is a read in this list: it can show a secret, as `docker inspect` can show env values.
  A Session in the operator's own terminal sees the same, and the Run sandbox is the limit, not this class.
- **Docker in jobs.** Left open for Testcontainers and local databases, which ADR 0006 names.
- **`terraform apply` is destructive.** It changes real infrastructure, and the roadmap counts deploys as destructive.
- **Not a Connector.** There is no sign-in, status or Disconnect, so it is a list, not a Connector row.
- **PROD for a context means it always asks.** A PROD database Connection is never given write access; a cluster is the
  operator's own to change, so a change to a marked context asks in every Access mode, `full` included, and never runs
  unasked. The operator decides each time.
- **The operator marks it.** The console cannot tell which context is production. The mark is kept by name in the settings,
  not read from `~/.kube/config`.
- **The command's own flag wins.** `kubectl --context prod apply` changes `prod` whatever the current context is.
- **The current context is read live.** When a command names none, the console asks `kubectl config current-context` at the
  moment of the command (8-second limit), not the last scan, since a `use-context` or the operator's terminal may have switched
  it since. Only when no context is marked is no read made. If the read fails the last scan's current context stands in, and
  if that is unknown too the command asks as 7 says.
- **A context is matched by name as written.** `--kubeconfig` and a `KUBECONFIG=` prefix are not resolved: a command that
  points at another file is judged by its flag or by the current context of the default config. A PROD context in another
  kubeconfig is caught only when the command names it.

## Not required

- **Finding the context in a wrapped command** or a script file. A wrapped command asks as a destructive one, and the
  Approval shows the whole command.
- **A schedule.** The check runs at start and on Refresh.
- **Running a tool for the operator** after it is installed (`colima start`, a sign-in). The console installs and finds; Sessions
  and the operator's terminal run them.
- **Docker Desktop.** Its installer needs an admin prompt a background install cannot answer. A Mac that has it is found as it is.
- **Install by any other route** than Homebrew.
- **Hiding `~/.kube` from a run.** The sandbox lets a run read the home folder, as ADR 0006 sets out; a run's own `cat` of
  the file is outside this spec.
- **A Repo's own tool choice** (a `.terraform-version`, an `mise` file) overriding the PATH.

## Safety

The agent gains no credential: it runs the operator's own CLIs in the Run sandbox as the operator's terminal does. The
classes make the console ask before a change to a cluster, a Helm release, infrastructure or a container, in every Access mode
but `full`, and before a delete or an unlisted command in every mode. Text from a log, a pull request or a cluster's own output
cannot start a delete in any mode. Jobs and pull request Sessions cannot change a cluster or infrastructure. A classifier on
the words of a command is not a boundary: a command can hide another in a script file. The Run sandbox and the Approval are
the boundary, and the Approval card shows the whole command.

## Database

None. The marked contexts are the setting `prod_kube_contexts`, a list of names, empty by default.

## API

### `GET /machine/local-tools`, `POST /machine/local-tools/refresh`

```json
{ "data": [ { "id": "kubectl", "name": "kubectl", "found": true, "version": "v1.31.0",
  "detail": null, "installing": false, "items": [ { "name": "dev-cluster", "note": "current", "prod": false }, { "name": "prod-cluster", "note": null, "prod": true } ] } ] }
```

`id` is one of `docker`, `kubectl`, `helm`, `terraform`, `tofu`, `aws`, `gcloud`, `az`. `installing` is true while Homebrew
runs for it. `items` are names only; `prod` is true for a kube context the operator marked PROD, false for every other item. No field holds a
token, a path to a credential or a certificate.

### `POST /machine/local-tools/install`

Body `{ "ids": ["kubectl", "helm"] }`. Answers 202 with the list. `validation_failed` for an empty list or an unknown id;
`invalid_state` while an install runs; `upstream_failed` is shown on the row, not returned.

### `PUT /machine/local-tools/kubectl/prod`

Body `{ "context": "prod-cluster", "prod": true }`; `context` is 1 to 200 characters. Answers 204. `validation_failed` for any
other body. Marking a marked context, or unmarking one that is not, changes nothing.

### Approval for a classed command

A `command` Approval of the existing list and decision endpoints. No new field. A change to a PROD context is a `prod_write`
Approval with `is_prod` true, as for a database.

## UI

- **On this Mac**: a titled list under the Connectors with Sync and, when tools are missing, "Install N missing". Eight rows,
  each with the tool's brand icon and name. Installed: the version and its facts as small chips, kube contexts with the current
  one first; a stopped Docker shows "installed, not running". Not installed: "Not installed" and an Install button.
- **Kube context chips**: each has a small PROD toggle, faint when off. A marked context shows the red PROD tag of a PROD
  Connection, and the toggle unmarks it.
- **States**: reading (first start), listed, installing (spinner, "Installing…"), install failed (reason on the row), and a tool
  whose check failed, which shows "could not read" with the reason.

## Rejected

- **A Connector for each tool.** Nothing to sign in to, and a status that would only mean "installed".
- **Reading `~/.kube/config`.** Tokens and certificates.
- **Refusing every write.** The operator uses these tools to change things.
- **Asking for every command, reads too.** A Session reading pods would stop at each `get`.

## Glossary

- **Local tool** (new): a command line tool the Mac already has set up and signed in, such as Docker, `kubectl` or `terraform`,
  which the console finds, lists and sorts the commands of into read, write and destructive. It is not a Connector.

## ADR

- **Operator approves agent never merges** (0002): Docker, Kubernetes, Helm and Terraform commands join the services the agent
  changes only by asking, and a change to a context the operator marked PROD asks in every Access mode, as a PROD write does.

## Seams

- **Command classes** (unit): 7, 8.
- **Detection** (backend, fake binaries on PATH): 1 to 4, 11.
- **Install** (backend, fake Homebrew): 5a to 5c.
- **Run guard and Approval** (backend + SQLite, fake agent runtime): 7, 9, 10.
- **Prompt note** (backend, fake agent runtime): 6, 13.
- **PROD contexts** (backend + SQLite, fake agent runtime and fake kubectl): 12 to 15; the target of a command (unit): 14.
- **Section** (frontend e2e, API mocked): 5, 5b, 12, UI states.
- **A real Docker, kubectl and Terraform** (by hand): 2, 7, 8.

## Out of scope

- A schedule, a Repo's own tool choice, hiding `~/.kube` from a run.
