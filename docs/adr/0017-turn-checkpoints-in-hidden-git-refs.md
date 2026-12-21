# Turn checkpoints in hidden git refs

After every turn of a Session in its own folder, the console saves the folder as a git commit whose parent is HEAD, under
`refs/ops-console/checkpoints/<session>/<n>`, as T3 Code does. Rewinding with Revert files too puts the folder back from
the checkpoint before the prompt; the Diff panel's Turn changes diff one checkpoint against the one before. The
console owns file rewind, so it works the same for every agent and catches shell writes as well as edit tools.

## Consequences

Every agent gets edit, delete and Edit from here with files. The branch, HEAD and the index the operator sees never
move, and the refs are never pushed or fetched. The cost is objects in the operator's repository until the Session goes:
deleting a Session deletes its refs, and git's own garbage collection then drops what nothing else holds. A folder that
is not the top of a git repository gets no checkpoints, and its turns cannot have their files put back.

A turn that pulled, merged or rebased changes thousands of files it never wrote. The checkpoint keeps only the turn's
own paths: those uncommitted at its start or end, those of commits HEAD left behind, and those of commits made since
the last checkpoint that no fetch brought in, read from the reflogs as T3 Code reads them.

## Considered Options

- **Claude Code's own file rewind**: sees only its edit tools, not shell writes, and only on Claude Code.
- **Commits on the Session's branch**: would move the operator's branch and show in `git log`.
- **Counting every changed file as the turn's**: simpler, but a `git pull` in a turn would bury its own edits.
