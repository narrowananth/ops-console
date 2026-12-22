# Repos

A Repo is a git repository on your machine that Sessions work in. Import one from a folder, or clone it from an address.

## Import a folder

1. Open Repos in the sidebar.
2. Press Local folder and pick one or more folders in your OS's folder dialog. On Linux it needs `zenity` or `kdialog`.

A path inside a repository imports its top folder. A folder that is not a repository imports every git repository in it, one level down. Its [`ops-console.json`](/docs/project-file/) can leave some out with `ignoreRepositories`.

The console reads the Git host from the `origin` remote: GitHub, GitLab or Bitbucket, over HTTPS or SSH. Any other remote, or none, makes a local Repo. The default branch comes from `origin/HEAD`.

## Clone from an address

1. On the Git URL tile, press Choose a clone folder… once. New clones go there.
2. Paste the address and press Clone & import.

The console clones over `https` or `ssh` with your own git login, and never prompts. `host/owner/name` reads as `https://host/owner/name.git`. An address with a password in it is refused. Cancel stops the clone and removes the folder.

## The Repo card

Each card shows the host, name, folder, branch, uncommitted changes or folder missing, and the Sessions it has. It also shows:

- the Repo's icon, from `ops-console.json`, a favicon in the Repo, or its Git host's mark;
- "ops-console.json: N scripts" with View, or the first error when the file is invalid;
- Actions, the Repo's own commands (see [Project file and Actions](/docs/project-file/));
- its [worktree cleanup](/docs/worktrees/#cleanup) rules.

Filter by name, folder or branch, and switch between All and Needs attention.

## Rename and remove

Rename changes only the name the console shows. Remove takes the Repo off the list and leaves the folder alone. A Repo with Sessions asks what to do with them.

## MCP Servers in a Repo

The servers in a Repo's `.mcp.json` show on the Integrations page with that Repo. See [MCP Servers](/docs/mcp-servers/).
