# Pull requests

Have the agent review a pull request, check the replies to its comments, or change code for the comments you pick, then merge it yourself.

## Before you start

Connect GitHub, GitLab or Bitbucket in Integrations, and import the repository in Repos. The Pull requests page then groups pull requests by what you do next: Changes requested, Checks failing, To review, Waiting on review, Ready to merge, and Merged or closed.

## Review a pull request

1. Open the pull request and press Review PR.
2. Optionally add a note on where to look.
3. The agent reads the change, compares it with the target branch and may run the tests.
4. The console posts each finding on its line, plus one summary comment.

## Check replies

Press Check replies once a thread has a reply. The agent checks each reply against the code, and the console posts its verdicts and resolves the fixed threads.

## Address comments

1. Tick the comments you want changed and press Address comments.
2. The agent changes the code. You can steer it in the chat.
3. The console commits and pushes the branch, replies to each thread and resolves the done ones.

Each thread also has its own Check reply and Address comment buttons.

## Merge

Approve or Request changes on a teammate's pull request. Merge stays off until a reviewer approves and while the branch conflicts with its base, and asks you to confirm.

## The PR Session

All of this runs in the pull request's one PR Session, so the agent remembers earlier rounds. Before each round the console moves it to the latest commit. Delete the PR Session to start fresh.

## Open a pull request from a Session

Press Open pull request in a Session, or ask the agent. The console pushes the branch with your git access, never forces it, and opens the pull request.
