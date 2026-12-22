# Output files and the Viewer

Files the agent writes for you go to the Session's output folder and show as chips in the conversation. The Viewer opens them over the page.

## Output files

Each Session has an output folder, and the agent is told to write every file meant for you there: a report, a table, a diagram. A file shows as a chip with its name and size on the message of the turn that wrote it. The chips appear when the turn ends, and stay after a reload.

The Session panel lists every Output file of the Session, newest first.

An Output file is kept as long as its Session. Deleting the Session deletes its folder.

## Save a file somewhere else

Ask the agent to put a file or a folder where you want it:

> Save the report to ~/Downloads.

The agent copies it there with its `save_file` tool, under the same name, with no Approval. The destination folder must exist. A file of the same name there is replaced; a folder of the same name is refused, never merged into. The Output file stays in the Session, so its chip still opens.

## The Viewer

Click a file chip, an attached file or a pasted image to open it in the Viewer. It shows the file by its type, with Source for every type that has one, Copy, Download and Close.

| Type | Shows as |
| ---- | -------- |
| Markdown | Formatted text, tables and task lists. HTML that GitHub allows draws; scripts never run |
| JSON, JSONL | A tree you can fold, with Expand all and Collapse all |
| Query result | A table with its Connection, query, row count and time |
| CSV, TSV | A table with a sticky header; click a header to sort. The first 1000 rows show |
| Mermaid (`.mmd`) | The diagram: flow, sequence, state, ER, class and Gantt |
| Graphviz (`.dot`) | The graph |
| HTML, SVG | The page, in a frame where its script never runs and that reaches no network |
| Images, PDF, video, audio | Themselves |
| Anything else | Download |

A file over 2 MB shows its first 256 KB as source, and Download has the rest.

A code block in an agent message in one of these languages has Expand beside Copy, which opens the block in the Viewer.

## Zoom

Pinch, `+` and `-`, or the zoom bar, zoom an image, a diagram, a PDF or an HTML page around the cursor. `0` goes to Fit and `1` to 100%. Double-click switches between Fit and 100%. Text views (Markdown, JSON, tables and source) zoom from 50% to 300% and reflow.

A diagram also has Copy as SVG, Copy as PNG and Full screen.

Nothing the agent wrote runs as a page or a script in the console.
