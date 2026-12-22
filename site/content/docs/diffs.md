# Diffs

The Diff panel shows what a Session changed: the whole branch, what is not committed, each turn and each commit. Comment on lines and the comments go to the agent with your next message.

## Open the Diff panel

Press Diff in the Session panel, type `/diff`, or press `mod+d`. It works for any Session with a folder.

## Sources

| Source | Shows |
| ------ | ----- |
| Changes | The branch against its base, committed or not, untracked files included |
| Uncommitted | The working tree against HEAD |
| Latest turn, Turn n | One turn's own files, from its [Turn checkpoint](/docs/edit-and-rewind/) |
| Commits | The branch's own commits, newest first, up to 100. Each links to the commit on the Git host |

The base of Changes is Automatic (the default branch on origin, else the local one) or a branch you pick, local or remote. Each Session keeps its own pick. A Session with [other Repos opened](/docs/sessions/) picks which folder to read.

## Toolbar

Refresh, Expand all files or Collapse all files, Unified or Split, Wrap, hide whitespace, hide test files, the file tree and Close. Clicking a file's path opens it in your editor. `mod+f` in the panel finds text across the shown files.

A diff over 1 MB, or a file over 3000 lines, is cut and says so. Binary files are not shown.

## Review comments

1. Click a line number to pick a line. Shift-click or drag down the numbers to pick a range.
2. Type a comment and press Comment (`mod+Enter`), or Quote to send the lines alone.
3. The comment waits as a chip above the composer. Comments from any number of files and sources go with your next message, Steer and Queue included.

## Settings › Diffs

| Setting | Default |
| ------- | ------- |
| Diff layout | Unified |
| Wrap long lines | On |
| Hide whitespace changes | On |
| Default file state | Collapsed |
| Diff colours | Red and green, or Blue and orange for red-green colour blindness |
| Open Changes proactively | Off. When on, a turn that changed 3 files or 50 lines opens the panel on Latest turn |
