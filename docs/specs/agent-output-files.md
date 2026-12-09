# Agent output files

**Status:** shipped
**Design:** none. Reuses the attachment viewer and file chip of the Session page.

## Problem

The agent makes a file the operator wants to see: a PDF, a spreadsheet, a chart, a zip. Running `open` in a run would
open windows on the operator's Mac, so the agent can only print a path and tell the operator to run `open` in their own
terminal. The console shows nothing.
The operator may also tell the agent to put the file somewhere, such as `~/Downloads`. A command could write there, but
the Action Log would show only a shell command, and a moved file would take its chip with it.

## Behavior

1. Each Session has an output folder. The agent is told its path and to write every file meant for the operator there,
   and not to run `open`, `xdg-open` or `start`.
2. A run's commands write and read in the output folder as the operator, with no sandbox
   ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).
3. A file the agent writes in the output folder shows in the Session's transcript as a chip with its name and size, on
   the message of the turn that wrote it. A file rewritten in a later turn shows on that later turn's message only.
4. A chip opens the file in the Viewer, as an attached file does: an image or PDF as itself, text as text, HTML and SVG in
   a frame where the file's own script never runs and which reaches no network, a type the Viewer draws (Markdown, JSON, CSV, Mermaid, Graphviz) as
   drawn ([output-viewer](output-viewer.md)), any other type (spreadsheet, zip, document) as a Download. Nothing the agent
   wrote ever renders as a page or script in the console.
5. Download keeps the file's own name.
6. The chip shows after a reload and in another tab, because the daemon keeps the list, not the page.
7. A file the agent names in text but did not write in the output folder gets no chip. The agent's text stays as it is.
8. A turn that is still running shows no chips; they appear when it ends.
9. Two Sessions have separate folders; a file of one never shows in the other.
10. An output file is kept as long as its Session. Deleting the Session deletes its output folder.
11. A Session with no output files has no chip. A run that fails mid-way still shows the files it wrote before it
    failed.
12. The operator tells the agent to save an Output file in a folder, such as `~/Downloads`, or to make a folder with
    files in it somewhere, such as a project in `~/Documents`. The agent builds a folder like that in the output folder
    first. It calls the console's `save_file` tool with the name of the file or folder and the destination folder's path,
    absolute or under `~/`. The tool runs at once in every Access mode, with no Approval, and its Action Log row names
    the file or folder and the destination.
13. The daemon copies the file to the destination under the same name. For a folder it makes a new folder of that name
    in the destination and copies the tree into it. The tool answers with the path it wrote. The Output file stays in
    the output folder, so its chip still opens.
14. The agent is told to put a file in another folder through `save_file`, and to say so when the tool is not in its
    list.
15. A destination folder that does not exist, a path that is a file, a relative path, or a symlink at the destination
    name gives the agent an error, and nothing is copied. The daemon never makes the destination folder itself, only
    the new folder of a folder save inside it. A file of the same name in the destination is replaced. A folder of
    that name already there is refused, never merged into, and nothing in it changes. Any folder the operator can write
    is a destination.
16. The tool takes only a bare name from the Session's output folder. A path, `..`, a leading dot or a file elsewhere
    on this Mac is refused. A folder holds plain files and folders, at any depth. One link, a file with a second hard
    link or anything that is not a plain file refuses the whole folder, and so does a folder with no file in it. A copy
    that fails part way removes the folder it made. The agent saves a file it wrote elsewhere by writing it in the
    output folder first.
17. A run the operator started, a PR Session's included, offers `save_file`. A job (Verification, Fix) and a thread
    answer have no output folder and offer none.

## Settled

- **Open how**: in the console only. The daemon never runs `open` on an agent file, so a `.app`, `.command` or
  `.terminal` file cannot start from a click.
- **Which files**: only the Session's output folder. The console serves no other path on this Mac.
- **Save where**: anywhere the operator can write. The daemon does the copy, as it does for pushes and pull requests,
  and macOS Full Disk Access of the app lets it write in folders such as `~/Documents`.
- **A folder is one save**: one call copies the whole folder, and one Action Log row records it.
- **No merge**: a folder save into a name that exists is refused. The agent renames the folder in the output folder or
  the operator picks another destination.
- **Copy, not move**: the file stays in the output folder. A move would break the chip and the history.
- **Type**: the Viewer's rule decides how a file shows ([output-viewer](output-viewer.md)); the daemon never serves HTML
  or SVG as a page.
- **Name**: the agent's file name is kept in the folder, unlike an attachment, because the agent picks it. The daemon
  serves only a bare file name that is in the folder, never a path.

## Not required

- **Open in the default Mac app** from the console. The operator downloads, then opens it themselves.
- **Moving or copying any file** that is not an Output file. The agent has no way to place a file it did not write in the
  output folder.
- **Cleanup when a Repo is removed.** The Sessions it takes with it leave their output folders in the data folder.
- **Subfolders.** A file in a subfolder of the output folder gets no chip.
- **Making missing destination folders** such as `~/Documents/a/b`. The agent builds `a/b` in the output folder and saves `a`.
- **A size or file-count limit** on a folder save.
- **Refusing destinations**, such as `~/.ssh` or `~/Library`: a save goes wherever the operator can write.
- **Live chips** while a turn runs. They appear when the turn ends.

## Safety

The agent gains one tool, `save_file`, which copies from the output folder to any folder the operator can write, at
once and with an Action Log row. Nothing confines the agent's own writes either (ADR 0006).

The daemon serves what the output folder holds, under the data folder. The folder holds files only: the
daemon serves no symlink and no file with a second hard link, and opens the file itself rather than trusting an earlier check, since the agent can swap a name between the two. It never writes through a symlink at the destination. A file's bytes reach the console with a type that never renders as a
page. A shell or git startup file (`.zshrc`, `.zprofile`, `.bashrc`, `.bash_profile`, `.profile`, `.gitconfig`) cannot
be written through the tool, since a name with a leading dot is never a file or folder of the output folder that the
tool takes. No new command, connection or network host.

## API

### Common

`OutputFile`:

- `name`: file name in the folder.
- `size`: bytes.
- `modified_at`: the time it last changed, as an ISO string. The page gives the file to the last agent message that
  started at or before this time.

| Status | Error code  | When                                              |
| ------ | ----------- | ------------------------------------------------- |
| 404    | `not_found` | Unknown Session, or a name that is not in its folder |

### `GET /sessions/:id/outputs`

Returns `{ data: OutputFile[] }`, files only, A to Z by name.

### `GET /sessions/:id/outputs/:file`

Streams one file with the viewer's type rule and `inline` disposition. A name with `/`, `..` or a leading dot, or a
symlink, is `not_found`.

### Console tool `save_file`

Input `{ name, folder }`: a bare name in the output folder and the destination folder, absolute or under `~/`. The
answer is `Saved the file to <path>`, or `The file was not saved: <why>` as an error result. The Action Log row reads
`save_file <name> to <folder>`.

## UI

The transcript's turn message gets a row of chips under the text, the same chip as Attached files. Click opens the
attachment viewer with the output address. No chips and no row when the turn wrote nothing. A file gone from disk shows
the viewer's error line.

## Rejected

- **`open` in the daemon**: runs the file with the operator's access; a `.command` or `.app` is code.
- **Serve any path under temp or the working folder**: a path guard for symlinks and `..`, and reads of files the
  operator never meant to show.
- **The agent writes the destination with a command**: a move takes the file from the output folder and breaks its
  chip, and the Action Log shows only a shell command. The prompt tells the agent to use `save_file`.
- **A Save to button only**: the operator still has to click each time, and the agent cannot finish the job they asked for.
- **Tell the agent to print `open <path>` for the operator**: the operator would run it by hand and the console would show nothing.

## Glossary

- **Output file**: a file the agent wrote in its Session's output folder for the operator, shown in the transcript and
  opened in the console, never launched on this Mac.

## Seams

- **Output folder and file list** (unit): 2, 3, 7, 8, 9, 11.
- **Output file API** (backend + SQLite): 5, 6, 10, and the `not_found` rows of API.
- **Agent prompt** (unit): 1, 14.
- **Save file tool** (backend + SQLite): 12, 13, 15, 16, 17.
- **Transcript chips** (frontend component): 3, 4, 6, UI.

## Out of scope

- Open in the default Mac app, behind its own type blocklist and click. A later spec.
- Files from Datadog, MCP servers or other tools. They are not the agent's own output.
