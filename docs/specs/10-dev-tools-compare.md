# Results and Comparisons: one question, every database, compared

**Status:** shipped
**Design:** the result tables of Dev tools in `design/ops-console.html`, drawn in a Session's transcript.

## Problem

The operator wants to ask one question ("find shop acme") and see what every database holds about it, without
opening a client per Connection or reading the agent's prose to work out which value came from where. Answers that
come back as text hide that: when Postgres says a shop is on `pro` and Mongo says `growth`, nothing shows the
operator that the two disagree.

## Behavior

1. Each Connection the agent queries gives one Result: the Connection, the query, the columns, at most 50 rows, the row
   count and the time it took. In the transcript it shows as a table under `── <name> · <type>`, the query under that,
   and ends `✓ <total> rows`, `· showing <n>` when cut, and the time.
2. A Result with no rows shows `· no matches`.
3. When Results from two or more Connections describe the same thing, the agent adds one Comparison: the key it
   matched on and its value, one column per Connection, one row per field. A row whose non-empty values differ is
   marked `◀ differs`, and the block ends with how many fields differ, or "Every shared field agrees." With nothing
   shared, there is no Comparison and the summary says so.
4. The answer ends with a summary line: `<rows> rows across <answered> of <queried> Connections`.
5. Results and Comparisons read back the same after a reload or from another tab, since they come from the
   transcript.
6. A Result or Comparison the console cannot read shows as a code block with its raw text. The rest of the message
   still shows.
7. Each Result and Comparison has Copy JSON. A Result also has Expand, which opens its JSON in the Viewer.

## Settled

- **How the agent hands over a table**: a fenced block in its reply, ```` ```ops-result ```` or
  ```` ```ops-compare ````, holding one JSON object. The console turns it into a `result` or `comparison` part,
  live and on read-back. Any other fence stays a `code` part.
- **Telling the agent**: a chat in a `repo` or `anonymous` Session that reaches a Connection, and every `devtools` run,
  is told to write one `ops-result` per Connection queried, one `ops-compare` when Results share a key, then the
  summary line ([connections-everywhere](connections-everywhere.md), [devtools-into-sessions](devtools-into-sessions.md)).
- **Who marks a difference**: the console. A Comparison row is marked when two of its non-empty values differ as
  text, spaces at either end aside. The agent's own opinion is not stored. A Comparison needs at least two
  Connections; one with fewer does not read (Behavior 6).
- **Caps**: 50 rows per Result and 200 characters per cell are shown; `total` keeps the real count. A larger
  block is cut on read, not refused. A cell that is an object or a list shows as its JSON text.
- **Type** on a Result comes from the Connection with that name. A name the console does not know shows without it.

## Not required

- **Joins the console runs**: the agent matches the rows; the console only lays out what the agent sent, with a
  Comparison to show the match.
- **Exact values**: the Result holds what the agent copied from the tool result. The `step` part above it still
  names the real query and Connection.
- **Paging past 50 rows**: the operator asks for the next page in words.

## API

### `Part` (extends `02-settings-agents`)

Two kinds join the union. `session.output` and `GET /sessions/:id/messages` carry them unchanged.

```json
{
  "kind": "result",
  "connection": "pg-tenant",
  "query": "select id, shop_domain, plan from shops where shop_domain like '%acme%' limit 5",
  "columns": ["id", "shop_domain", "plan"],
  "rows": [["4812", "acme.example.com", "pro"]],
  "total": 1,
  "ms": 12
}
```

- `query`: the query as the agent ran it, or null.
- `rows`: cells are strings, numbers, booleans or null.
- `total`: rows the query matched, or null when unknown.
- `ms`: time the query took, or null.

```json
{
  "kind": "comparison",
  "key": "shop_domain",
  "value": "acme.example.com",
  "connections": ["pg-tenant", "mongo-prod"],
  "rows": [{ "field": "plan", "values": ["pro", "growth"], "differs": true }]
}
```

- `values`: one per entry in `connections`, null where that Connection has no value.
- `differs`: set by the console (Settled).

## UI

- **Result**: monospace, rows ruled. A long cell wraps inside its column, and a cell holding a whole JSON object or
  list shows it indented, one key per line. A Result of one row with more than 3 columns shows as `field` and
  `value`, one line per column.
- **Comparison**: under `■ Compared on <key> = <value>`, with a column per Connection; marked rows end `◀ differs`.

## Rejected

- **Reading MCP tool results in the console**: every server answers in its own text shape (dbhub JSON, Mongo
  EJSON, Redis lines), so the console would need a parser per server and still could not match rows across them.
- **An in-process render tool the agent calls**: each call would be an MCP tool call with an Action Log row of its
  own, for a table the reply already holds.
- **A merged table only**: hides which Connection said what, which is the point of the Comparison.

## Glossary

- **Result**: the rows one Connection gave for one question, shown as a table under the Connection's name.
- **Comparison**: the agent's match of Results from two or more Connections on one key, one row per field, with the
  rows that differ marked.

## Seams

- **Backend + SQLite, over HTTP and WebSocket** (fake agent SDK): 1, 3, 5, 6, the caps, `differs`, and the
  instructions a run gets.
- **Browser** (Playwright, with the API answered by the test): the Result and Comparison tables, 2, 4, 7.

## Out of scope

- Charts or saved queries.
- Comparing across questions or over time.
