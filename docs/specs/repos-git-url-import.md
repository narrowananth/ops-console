# Repos: import from a Git URL, and a card list

**Status:** shipped
**Design:** the Repos page (`frontend/src/repos/`): an "Add a repo" section of two tiles, Local folder and Git URL, and the imported repos as cards, three across on a wide page.
**Open:** no clone ran against a real Git host. Unverified: that an ssh clone finds the operator's key when the daemon is started by launchd, that a credential helper answers an https clone made with prompts off, and the wording git gives for each refusal, which the advice under a failure matches by text.

## Problem

Repos could only be imported from a folder already on the Mac. To work on a repository that is only on a Git host the operator had to clone it in a terminal first, then import the folder. The list was one tall row per repo, 33 of them a long scroll.

## Behavior

### Clone folder

1. The clone folder is the `clone_folder` of the `repos` setting: an absolute path, or null until the operator chooses one. It is stored in the settings table like every setting, so it stays across restarts and updates; a state from before this change has no row and reads as null. Nothing is created or moved by an update.
2. The Git URL tile shows it as `Clones into ~/Code / orders`. Before one is chosen it shows **Choose a clone folder…** and **Clone & import** is off. Clicking the folder opens the Finder's dialog for one folder, asking "Choose the folder to clone into"; the choice is saved at once, whether or not a clone follows.
3. Changing it affects the next clones only. The page says so: "Saved. New clones go to ~/Work; repos already cloned stay where they are."
4. `POST /repos/pick-folder` takes an optional body `{ multiple, prompt }`; with none it is the dialog for one or more repositories, as before.

### Clone

5. `POST /repos/clone` takes `{ url, name? }`. It checks the address, clones into a new folder named `name` (or the repository's name from the address) inside the clone folder, imports that folder as a Repo and answers it with 201. With no clone folder it is `validation_failed`, "Choose a clone folder first".
6. Only `https` and `ssh` are cloned: `https://host/owner/name`, `ssh://user@host/owner/name`, `git@host:owner/name.git`, and `host/owner/name`, which is read as `https://host/owner/name.git`. A user name in the address is kept. Refused with `validation_failed` before git runs: `file:`, `git:`, `http:` and any other scheme, a local path, an address that starts with `-`, one with a space, one longer than 500 characters, one with no owner and name, and one with a password in it (`user:secret@`). The password is never repeated in the answer.
7. The folder name takes letters, digits, dots, dashes and underscores and starts with a letter or digit. A folder that exists and is not empty is `duplicate`, 409, and is left as it is.
8. The clone runs with the operator's own git login and never prompts: `GIT_TERMINAL_PROMPT=0`, and ssh runs with `BatchMode=yes` unless the operator set `GIT_SSH_COMMAND`. Repository hooks and `core.fsmonitor` are off. A clone that git refuses is `upstream_failed`, 502, "Could not clone: " and git's last line. A clone over 10 minutes is given up.
9. A browser that stops waiting, which is what Cancel does, stops the clone: git is killed and removes the folder it made.

### Page

10. The Git URL tile reads the address as it is typed: the host (GitHub, GitLab, Bitbucket, or the hostname of any other host) and `ssh` or `https`, and "read as" when `host/owner/name` was completed. An address that cannot be cloned says why under the box.
11. While a clone runs the box and folder are off, the button is **Cancel**, and the time it has taken shows. A refused clone shows git's line in a box with what to do for the common causes: no saved https login, an ssh key that is not allowed, a clone folder that cannot be reached, a repository that is not found.
12. The imported repos are cards, three across when the page is wide, two when medium and one when narrow, with every repo shown. A card has the host icon, name, host, folder, branch, **uncommitted changes** or **folder missing**, the Sessions it has, and **Remove**, which appears on hover and asks first as before. A filter box matches words in the name, folder or branch; **All** and **Needs attention** (changes not committed, or a missing folder) switch the list.

## Settled

- **The folder is saved on the daemon, not in the browser.** It has to survive an update, a new browser profile and the dev and installed apps' different origins, and the clone reads it on the server.
- **No default clone folder.** A folder the operator did not choose is a surprise on disk; the first clone asks once.
- **https and ssh only, no password.** A password in a URL is saved in the clone's `.git/config` and shown on screen.

## Not required

- Listing the repositories of a GitHub or Bitbucket account to pick from; that needs a token.
- Clone progress beyond the time elapsed; a shallow or partial clone; submodules.
- A password prompt: a private https repository needs a git credential helper, or the ssh address.
- Detecting a token used as the user name of an https address (`https://TOKEN@host/…`).

## Safety

The clone runs in the daemon as the operator, outside the Run sandbox, as the console's other git work does (ADR 0006). The agent has no new tool and cannot call the endpoint.

## Database

None. `repos` is a settings key with a default.

## API

`POST /repos/clone`, `POST /repos/pick-folder` with a body, and `PATCH /settings` with `{ repos: { clone_folder } }`. `shared/src/repos.ts` holds the shapes and `parseCloneAddress`, which the page and the daemon both use.

## Seams

- **Address parser** (unit, `backend/test/clone-address.test.ts`): 6, 7, 10.
- **Clone endpoint, clone folder and dialog** (backend over HTTP with real git and a local source, `backend/test/repos-clone.test.ts`): 1 to 9.
- **Page** (frontend e2e, API mocked, `frontend/e2e/repos.spec.ts`): 2, 3, 10 to 12.
- **A real Git host** (by hand): 8.
