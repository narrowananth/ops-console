# Local tools on this Mac

**Status:** shipped
**Unverified:** `hashicorp/tap/terraform` installs from a Mac with the tap not yet added; the other formulas and the `gcloud-cli` cask were found in Homebrew's local data.
**Design:** a section "On this Mac" on Integrations, as a grid of tiles. No new page.

## Problem

A developer's Mac already has Docker, Kubernetes contexts, Helm and Terraform set up, with their own logins. The operator
wants a Session to use them with no setup in the console, as their own terminal does. A Session can run `docker` or
`kubectl`, but it does not know what is there.

## Behavior

### Finding the tools

1. The daemon looks for these Local tools on the operator's login PATH: `docker`, `kubectl`, `helm`, `terraform`, `tofu`,
   `aws`, `gcloud`, `az`, `nginx`. It looks at start and when the operator presses Sync. A tool that is not installed is listed as
   not found, never as an error.
2. For each tool found it reads one fact with the tool's own command, all tools at once, each with an 8-second limit
   (45 seconds for `gcloud` and `az`, which start slowly):
   - Docker: its version, the current context and whether the daemon answers. A Docker that is installed but stopped reads
     "installed, not running".
   - kubectl: the names of its contexts and which is current, from `kubectl config get-contexts -o name` and
     `kubectl config current-context`. The console never reads `~/.kube/config` itself and shows no user, token or
     certificate.
   - Helm, Terraform, OpenTofu, `gcloud`, `az`: the version line.
   - AWS: the profile names, from `aws configure list-profiles`.
   - nginx: the version and its Homebrew log folder ([nginx-local-tool](nginx-local-tool.md)).
3. The answer is kept in memory, never in the database. Nothing is signed in and nothing is stored in the Keychain.
4. `GET /machine/local-tools` returns the list. `POST /machine/local-tools/refresh` runs the check again and returns it.

### Showing them

5. Integrations shows "On this Mac" under Programs (`03-settings-mcp-servers` Behavior 17): always the same nine tiles,
   in a fixed order. The programs Connectors use have their own section after it
   ([connector-programs-on-this-mac](connector-programs-on-this-mac.md)). An installed tool shows its name, version and
   facts (Docker's context and state, the kube contexts with the current one first and marked, the AWS profiles). A tool
   that is not installed shows "Not installed" and an Install button. "Sync" beside the title looks again; "Install N
   missing" beside it, when any are missing, installs them all. When Docker runs and the console found databases in its
   containers that are not Connections yet, a line under the tiles says how many and to ask the agent in any Session to
   set them up as Connections.

### Installing

5a. Install runs Homebrew for the tool: Docker `docker` and `colima` (the CLI and a VM runtime that needs no admin prompt),
    kubectl `kubernetes-cli`, Helm `helm`, Terraform `hashicorp/tap/terraform` (Homebrew's own list has no Terraform), OpenTofu
    `opentofu`, AWS `awscli`, `gcloud` the `gcloud-cli` cask, `az` `azure-cli`, nginx `nginx`. The command is fixed per tool. The
    operator's click starts it; the agent has no tool to start it.
5b. `POST /machine/local-tools/install` takes `{ ids }`, one or more program ids, answers 202 with the list at once and
    installs one at a time in the background. A request while an install runs queues behind it; an id that is already
    installed, or already installing, is skipped.
5c. While Homebrew installs a program, its tile's button reads "Installing…" with a spinner and is disabled, and under it
    are Homebrew's last 8 lines, out and error together, each cut at 300 characters. Each new line reaches the page over
    the socket (`local_tool.changed`) as Homebrew prints it, with secret values masked as everywhere else; the list also
    reads again every 3 seconds while one installs. The lines are kept in the daemon's memory, so a page that loads
    mid-install shows the same. Other tiles, Sync and "Install N missing" stay usable.
5d. When Homebrew ends well, the daemon looks at that program alone again, on the login PATH as it is then, before its
    tile stops reading as installing, and sends the row: the tile shows it installed with its version, with no Sync. A
    Sync whose scan began before the install ended keeps that newer row.
5e. When Homebrew exits non-zero, runs past 10 minutes or is gone when the install starts, the tile shows "install
    failed: <reason>", where the reason is Homebrew's last `Error:` line, even when more lines follow it, else what went
    wrong ("brew exited with code 1", "brew stopped (signal SIGKILL)", "took longer than 10 min", "Homebrew is missing").
    Running out of time stops Homebrew and everything it started (SIGTERM, then SIGKILL after 2 seconds), and the next
    queued install starts once they have all stopped. Homebrew's last lines stay under it, and the button reads "Try
    again". The failure stays until the next install of it or Sync.
5f. Homebrew missing when the operator presses Install is refused with "Homebrew is missing: install it from brew.sh",
    shown under the section title, and nothing runs. A tool installed this way that is stopped (Docker without `colima
    start`) reads "installed, not running", as in 2.

### Telling the agent

6. A Session's own runs (the operator's messages) get a short note in the system prompt when at least one tool is found:
   which tools exist with their version and state, Docker's contexts, and the kube contexts with the current one. It says
   they run with the operator's own logins, as in their terminal, and asks the agent to read a cluster or a container
   before it changes it and to say which context a kubectl command will use. A job the console starts and a pull
   request's Session get the note without the kube contexts.
7. A command of these tools is a Bash command like any other (ADR 0006): the console neither sorts it nor asks about it,
   and it writes an Action Log row before it runs. In an Access mode other than Full, Claude Code's own prompt for it
   reaches the operator as an Approval.

## Settled

- **Found, not connected.** The tools use the operator's own logins, so there is nothing to connect. The console finds
  them and says what they reach. This is the "default connect" the operator asked for.
- **The tool's own command, not its config file.** `kubectl config get-contexts` prints names. Reading `~/.kube/config`
  would put tokens and certificates in the daemon's hands for no reason.
- **Not a Connector.** There is no sign-in, status or Disconnect, so it is a list, not a Connector card.

## Not required

- **A schedule.** The check runs at start and on Sync.
- **Running a tool for the operator** after it is installed (`colima start`, a sign-in). The console installs and finds; Sessions
  and the operator's terminal run them.
- **Docker Desktop.** Its installer needs an admin prompt a background install cannot answer. A Mac that has it is found as it is.
- **Install by any other route** than Homebrew.
- **Hiding `~/.kube` from a run.** A run reads the home folder as the operator does (ADR 0006); a run's own `cat` of the
  file is outside this spec.
- **A Repo's own tool choice** (a `.terraform-version`, an `mise` file) overriding the PATH.

## Safety

The agent gains no credential: it runs the operator's own CLIs as the operator's terminal does (ADR 0006). The console
reads names only, so no kube config, token or certificate reaches the daemon, a page or the prompt.

## Database

None.

## API

### `GET /machine/local-tools`, `POST /machine/local-tools/refresh`

```json
{ "data": [ { "id": "kubectl", "name": "kubectl", "found": true, "version": "v1.31.0",
  "detail": null, "installing": false, "items": [ { "name": "dev-cluster", "note": "current" }, { "name": "prod-cluster", "note": null } ],
  "kind": "tool", "used_by": [], "installable": true, "hint": null, "output": [], "install_failed": false } ] }
```

`id` is one of `docker`, `kubectl`, `helm`, `terraform`, `tofu`, `aws`, `gcloud`, `az`, `nginx`, then the Connector programs.
`installing` is true while Homebrew runs for it or it waits its turn. `output` holds Homebrew's last 8 lines while it
installs the program and after its install failed, and is empty otherwise. `install_failed` is true after a failed
install, with the reason in `detail`, until the next install or Sync. `items` are names only. No field holds a token, a
path to a credential or a certificate.

### `POST /machine/local-tools/install`

Body `{ "ids": ["kubectl", "helm"] }`. Answers 202 with the list. `validation_failed` for an empty list, an unknown id or
a program the console cannot install; `invalid_state` when Homebrew is missing. A failed install is shown on its tile,
not returned.

### `local_tool.changed` (WebSocket)

`{ "tool": <one row as above> }`, sent on each new line of Homebrew's output, when an install ends and when it fails.
The page puts the row into its list in place.

## UI

- **On this Mac**: a titled grid of tiles under Programs on Integrations ("Programs already on your Mac. Nothing to sign
  in to."), with Sync and, when tools are missing, "Install N missing". Nine tiles, each with the tool's brand icon and
  name. Installed: the version and its facts as small chips, the current kube context first; a stopped Docker shows
  "installed, not running". Not installed: "Not installed" and an Install button.
- **States**: reading ("Reading…" on first start), listed, installing (the button reads "Installing…" with a spinner and
  is disabled; Homebrew's last lines below, in small monospace), installed (version and facts, as soon as Homebrew ends),
  install failed ("install failed: <reason>" in the warning colour, Homebrew's last lines below, and "Try again"), a list
  that does not load ("Could not read: <reason>"), and a tool whose check failed, which shows the reason.

## Rejected

- **A Connector for each tool.** Nothing to sign in to, and a status that would only mean "installed".
- **Reading `~/.kube/config`.** Tokens and certificates.
- **Refusing every write.** The operator uses these tools to change things.
- **Asking for every command, reads too.** A Session reading pods would stop at each `get`.

## Glossary

- **Local tool** (new): a command line tool the Mac already has set up and signed in, such as Docker, `kubectl`, Helm or
  Terraform. The console finds it, lists it under On this Mac in Integrations and names it in a Session's prompt. A
  command of it runs as any other command does. It is not a Connector.

## Seams

- **Detection** (backend, fake binaries on PATH, `backend/test/local-tools.test.ts`): 1 to 4.
- **Install** (backend, fake Homebrew): 5a to 5f.
- **`brew` itself** (backend, a `brew` script on the PATH): what it prints, a non-zero exit, a missing `brew`, a timeout.
- **Prompt note** (backend, fake agent runtime): 6.
- **Section** (frontend e2e, API and socket mocked, `frontend/e2e/local-tools.spec.ts`): 5, 5b to 5e, UI states.
- **A real Docker, kubectl and Terraform** (by hand): 2.

## Out of scope

- A schedule, a Repo's own tool choice, hiding `~/.kube` from a run.
