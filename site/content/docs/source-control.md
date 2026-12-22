# Commits and pull requests

Commit, push and open a pull request from a Session. The agent writes the work; the console pushes the branch and opens the pull request, as you.

## Commit, push and PR

The Session panel has one split button, Commit, push & PR. It does the next step:

1. **Commit** while files are uncommitted. It asks for a message; a blank one gets a message from the file names, or from your [text generator](/docs/text-generation/). Commit on new branch makes an `ops/<words>` branch that the Session then follows.
2. **Create PR** when the branch has commits its base lacks and no open pull request.
3. **Push** otherwise.

Its menu lists all three. Push never forces. When the branch moved on origin, the console rebases your commits onto it and pushes again; a rebase that conflicts stops, and nothing is pushed.

## The Repo's hooks run

Commits run the Repo's own git hooks, and the output shows. The agent is told to let hooks finish, fix what they report and commit again, and never to skip them with `--no-verify`, `HUSKY=0` or `SKIP=`. Nothing stops a command that skips them; the instruction is the guard.

## Open a pull request

Create PR, or `/pr` in the composer, opens a dialog with a title, a description and a base branch. The console fills them from the branch's commits, or has your text generator write them. Change the base to any branch origin has, then confirm.

You can also ask the agent: "open a PR". It calls the console's `open_pull_request` tool with a title and description, and the console pushes and opens it with no Approval, in every Access mode.

It works for Repos on GitHub, GitLab and Bitbucket, through the host's CLI (`gh`, `glab` or `bkt`) signed in on its [Connector](/docs/connectors/). Two clicks, or two browsers, open one pull request.

A Fix opens its pull request the same way, titled with the Alert's title, once you confirm the Report. See [Monitor and Fix](/docs/monitor/).

## The Session's pull requests

The Session panel lists the pull requests the Session opened, newest first, with each one's title, state and checks. The open pull request of the Session's current branch shows first, even when the console did not open it. A pull request only named in the conversation does not show.

To review a pull request, see [Pull request review](/docs/pull-requests/).
