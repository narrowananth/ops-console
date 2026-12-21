# Connections

Let the agent query your databases. You add, change and remove Connections on the Connections page, under Set up in the sidebar, or by asking the agent in a Session.

## Add a Connection

1. In any Session other than a PR Session, ask: "add the orders Postgres on localhost:5432, read only".
2. Type the password in the masked field the Session shows. The agent never sees it.
3. The agent checks the login with one read, then saves the Connection. It saves nothing if the check fails.

The agent can also take a login from a file such as `.env`, or find databases already running on your machine, in Docker or installed. Ask "which Connections do I have?" for a list.

Types:

- Relational: Postgres, MySQL, MariaDB, SQL Server, CockroachDB, TiDB, OceanBase, PGlite, Oracle, SAP HANA, Dameng DM8, KingbaseES and self-hosted libSQL.
- Files: SQLite and DuckDB.
- Cloud: Firebase, Spanner, MotherDuck, Turso and Cloudflare D1.
- Analytics: ClickHouse, StarRocks, Redshift, Databend, BigQuery, Snowflake, InfluxDB 3, Trino, Presto, Teradata and Cloudflare R2 SQL.
- Key-Value and Document: MongoDB, Redis and DynamoDB.
- Other: Kafka.

## On the Connections page

New Connection opens a picker of every type by category, with a search. Pick one, fill in its fields, then Test or Save. When the type's server is not on your machine yet, picking it installs it, and Test and Save wait for the install. To fill the form from a connection URL such as `postgres://user:pass@db.example.com:5432/orders`, paste it into Import from URL.

Each Connection in the list has Check, Edit and Delete. A Connection the agent adds or changes in a Session shows up there without a reload.

## Change or remove one

Ask in plain words: "the orders password changed", "let it write to orders", "remove orders". Changes apply from the next run.

## Access Level

| Access Level | The agent may |
| ------------ | ------------- |
| none | Not use it |
| read | Read only; writes are refused |
| read and write | Read and write, without asking |

Every Session reaches every Connection whose Access Level is not none.

Read is offered only where the type's server enforces read-only. Redis, StarRocks, Databend, Turso, libSQL, Cloudflare D1, Trino, SAP HANA and Teradata offer none and read and write. Presto and Cloudflare R2 SQL offer none only, because no MCP server reaches them yet. The form says why.

<div class="callout warn">

Rows the agent reads go to the agent's provider. Give a production database read or none unless you want the agent to write there.

</div>

## Ask about your data

Ask a question, such as "compare user 42 in staging and prod". Each Connection queried shows a Result table; when two describe the same thing, a Comparison marks the fields that differ. Each has Copy JSON.

## When a Connection fails

The console checks each Connection every two hours. A Session that used a failing one shows a notice with the reason: ask the agent to fix it.
