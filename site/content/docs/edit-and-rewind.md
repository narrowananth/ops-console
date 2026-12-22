# Edit, rewind and fork

Take a conversation back to an earlier prompt, with or without the files, or branch it into a new Session.

## Turn checkpoints

After every turn the console saves the Session's folder as a Turn checkpoint: tracked and untracked files, not ignored ones. It is a git commit under `refs/ops-console/checkpoints/`, so your branch, HEAD and index stay as they were, and it is never pushed.

A folder that is not a git repository gets no checkpoints. Its turns run as before; only putting files back is lost.

## Edit from here

Hover any prompt you sent and press Edit from here, while no run is going. The conversation goes back to just before that prompt, and the prompt returns to the composer with its files, skill and picked elements. Then pick:

- **Revert and keep changes** leaves the files as they are.
- **Revert files too** puts the folder back as the checkpoint before that prompt held it, edits you made since included.

Later turns are gone. A note above the composer names the files put back with their line counts, or says the files were left.

Edit and Delete on your last prompt rewind the same way. Delete asks with a Revert files too box, ticked when the prompt has a checkpoint before it.

## When it is refused

Nothing changes, conversation or files, when:

- a run is going in the Session;
- the Session has run on Codex and on another agent;
- you ask for Revert files too and the checkpoint before the prompt is missing;
- you ask for Revert files too and another Session works in a folder inside this one's, or around it.

Files in another Repo [opened to the Session](/docs/sessions/) are not in its checkpoints and stay as they are.

## Fork from a response

Fork on a finished agent response opens a new Session with the conversation up to that response, in a worktree of its own. In a Repo Session the fork takes the checkpoints up to that point too. A fork joins the [group](/docs/session-list/#session-groups) of the Session it came from. A Session that has run on Codex cannot fork.

## See a turn's changes

The [Diff panel](/docs/diffs/) shows each turn's own files against the turn before.
