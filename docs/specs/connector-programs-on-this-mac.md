# Connector programs on this Mac

**Status:** shipped
**Design:** the "On this Mac" section of Integrations (`frontend/src/integrations/local-tools.tsx`): the same tiles, in a second section, "Used by Connectors", with its own entry in the side tab.
**Open:** nothing was run against a real Homebrew. Unverified: the formulas for `gh`, `github-mcp-server`, `glab` and `uv` come from Connect's own install code and its messages; where to get `pup` comes from the name of its mise install (`github-datadog-labs-pup`). No Homebrew formula was checked for `pup`, `bkt` or `slashdocs`.

## Problem

On this Mac lists nine tools: Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az and nginx ([nginx-local-tool](nginx-local-tool.md)). A Connector needs other programs on the Mac: `pup` for Datadog, `gh` and `github-mcp-server` for GitHub, `glab` for GitLab, `bkt` for Bitbucket, `slashdocs`, `uvx` for AWS, `npx` for Render, Terraform, Jenkins, Azure DevOps, Outlook and Teams, and Homebrew to install the rest. When one is missing the operator learns it from a failed Connect. The section shows none of them, so there is no way to see what the Mac lacks before pressing Connect.

## Behavior

1. The scan also looks for nine programs on the operator's login PATH: `pup`, `gh`, `github-mcp-server`, `glab`, `bkt`, `slashdocs`, `uvx`, `npx` and `brew`. The rules are the Local tools' (see [local-tools-on-this-mac](local-tools-on-this-mac.md) 1 to 4): found or not found, never an error; the version from the program's own command with an 8-second limit, all at once; kept in memory, never in the database; no config file or credential is read.
2. The version command is `--version` for each except `slashdocs`, whose command is `slashdocs version`.
3. `GET /machine/local-tools` and `POST /machine/local-tools/refresh` return the nine Connector programs after the nine Local tools. Each entry keeps its fields and gains four, with defaults so an older client still parses it:
   - `kind`: `tool` for a Local tool, `connector` for a Connector program.
   - `used_by`: the Connector names that use it: `pup` Datadog; `gh` and `github-mcp-server` GitHub; `glab` GitLab; `bkt` Bitbucket; `slashdocs` slashdocs; `uvx` AWS; `npx` Render, Terraform, Jenkins, Azure DevOps, Outlook and Teams; `brew` GitHub and GitLab, whose Connect installs with it. Empty for a tool.
   - `installable`: whether the console can install it.
   - `hint`: for a program that is not installable, where to get it. Null otherwise.
4. Integrations shows the nine Local tool tiles under On this Mac. The nine Connector programs are their own section, "Used by Connectors", after it: name, version, and "Used by GitHub". The side tab lists both under PROGRAMS: **On this Mac** counts the Local tools, **Used by Connectors** counts the Connector programs, and each shows only its own section when picked; All shows both. A program that is missing shows "Not installed" and an Install button when it is installable, else its hint. Each section has its own Sync, which looks at both, and its own "Install N missing", which counts only its missing installable programs. A daemon from before this change lists no Connector program, so the section and its side tab entry do not show.
5. Installing runs a fixed Homebrew command: `gh` is `brew install gh`, `github-mcp-server` is `brew install github-mcp-server`, `glab` is `brew install glab`, `uvx` is `brew install uv`. `pup`, `bkt`, `slashdocs`, `npx` and `brew` are not installable: `POST /machine/local-tools/install` with one of them is `validation_failed` and names its hint, and nothing runs. Their hints: `pup` at github.com/datadog-labs/pup; `bkt` at github.com/avivsinai/bitbucket-cli; `slashdocs` as "Install the slashdocs CLI"; `npx` as "It comes with Node.js"; `brew` at brew.sh.
5a. An install shows on the program's tile in Used by Connectors as on a Local tool's ([local-tools-on-this-mac](local-tools-on-this-mac.md) 5b to 5e): "Installing…" on a disabled button with Homebrew's last lines below while it runs; the program's version and "Used by …" as soon as it ends, with no Sync; on failure, "install failed: <reason>", Homebrew's last lines and "Try again", until the next install or Sync. The program is one row in the list, so the tile updates wherever it shows.
6. These programs are not Local tools in the agent's sense. A run's prompt note lists only the Local tools. A `gh` or `pup` command runs in the run's shell or as an Integration command (`run_integration`). Connect and Disconnect do not change.

## Settled

- **One list, with a `kind`.** The scan, Sync, the in-memory cache and the install queue are the Local tools'; a second endpoint would copy them. The agent's note filters on `kind`.
- **The Connector programs' tiles have no accessible name of their own.** Browser tests, and screen readers, find a Connector's card by a name such as `GitHub` as a substring, and a tile named `GitHub CLI` would match it too.
- **Each tile carries its product's own mark.** `pup`, `gh`, `github-mcp-server`, `glab`, `bkt` and `slashdocs` use their service's mark; `uvx` uses uv's, `npx` Node.js's and `brew` Homebrew's, all three from Simple Icons (CC0) like the others.

## Not required

- `git` and `ssh`, which Repos uses.
- Showing whether each program is signed in; the Connector's own card does.
- A Homebrew formula for `pup`, `bkt` or `slashdocs`, and upgrading a program that is too old.

## Safety

The scan runs a fixed command with a fixed flag per program, by the path found on the login PATH. No text from a request reaches a command. A program that does not answer in 8 seconds reads as such.

## Database

None.

## Seams

- **Scan and install** (backend over HTTP, a fake Mac and a fake Homebrew, `backend/test/local-tools.test.ts`): 1 to 3, 5, 5a, 6.
- **Sections and side tab** (frontend e2e, API mocked, `frontend/e2e/local-tools.spec.ts`): 4.
- **A real Mac and Homebrew** (by hand): 5.

## Glossary

- **Local tool** gains its sibling: a **Connector program** is a program a Connector runs or installs with, such as `pup` or `gh`, listed under On this Mac and not named to the agent.
