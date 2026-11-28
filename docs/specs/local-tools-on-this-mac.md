# Local tools on this Mac

**Status:** shipped
**Open:** whether a Kubernetes context can be marked PROD, and what a marked one allows (see Not required).
**Design:** a section "On this Mac" at the foot of Integrations (`design/ops-console.html`), under the Connectors, as plain rows. No new page.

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

5. Integrations shows "On this Mac" under the Connectors: one row per tool, with its name, its version or "not found", and
   its facts (Docker's context and state, the kube contexts with the current one marked). Refresh sits beside the title. A tool
   not found shows greyed with no button.

### Telling the agent

6. A Session's own runs (the operator's messages) get a short note in the system prompt when at least one tool is found:
   which tools exist, Docker's context and state, the kube contexts and which is current, and the rule in 8. A job the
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

## Not required

- **Marking a Kubernetes context PROD.** The console marks nothing but a database Connection today, and PROD there means
  never written. A PROD mark for a context needs its own store and a decision on what it allows, so it waits for the
  operator's answer. Until then every write asks and every delete always asks, whatever the context.
- **Treating an unmarked context as PROD.** Not built. It would make every write on a Mac with no mark refuse, which no
  spec has asked for.
- **A schedule.** The check runs at start and on Refresh.
- **Running a tool for the operator.** The console only finds them. Sessions run them.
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

None.

## API

### `GET /machine/local-tools`, `POST /machine/local-tools/refresh`

```json
{ "data": [ { "id": "kubectl", "name": "kubectl", "found": true, "version": "v1.31.0",
  "detail": null, "items": [ { "name": "dev-cluster", "note": "current" }, { "name": "prod-cluster", "note": null } ] } ] }
```

`id` is one of `docker`, `kubectl`, `helm`, `terraform`, `tofu`, `aws`, `gcloud`, `az`. `items` are names only. No field holds a
token, a path to a credential or a certificate.

### Approval for a classed command

A `command` Approval of the existing list and decision endpoints. No new field.

## UI

- **On this Mac**: a titled list under the Connectors with Refresh. Each row: the tool's name, the version, and its facts as
  small chips. Kube contexts show the current one first. A stopped Docker shows "installed, not running". A tool not found is
  grey with "not found".
- **States**: reading (first start), listed, and a tool whose check failed, which shows "could not read" with the reason.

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
  changes only by asking.

## Seams

- **Command classes** (unit): 7, 8.
- **Detection** (backend, fake binaries on PATH): 1 to 4, 11.
- **Run guard and Approval** (backend + SQLite, fake agent runtime): 7, 9, 10.
- **Prompt note** (backend, fake agent runtime): 6.
- **Section** (frontend e2e, API mocked): 5, UI states.
- **A real Docker, kubectl and Terraform** (by hand): 2, 7, 8.

## Out of scope

- Marking a context PROD, a schedule, a Repo's own tool choice, hiding `~/.kube` from a run.
