# Connections

Let the agent query your databases. There is no Connections page: the agent saves them for you in a Session.

## Add a Connection

In any Session other than a PR Session, give the agent a database: a URL such as `postgres://reader@db.example.com:5432/orders`, a host and login in plain words, or a file such as `.env` or `docker-compose.yml`. The agent works out the type, host, port, database and user, checks the login with one read, and saves the Connection. It does not ask first.

- When it needs a password it cannot find, the Session shows a masked field. Type it there; the agent never sees it.
- If the check fails, nothing is saved. The agent says why and what to change, such as the password or the port.
- If a Connection already reaches the same database, the agent updates that one instead of adding a second.

The agent also saves databases it finds on its own: ones running on your machine, in Docker or installed, and ones named in your projects' `.env` and `docker-compose.yml` files or in apps such as DBeaver or TablePlus. Each is saved only if its check passes. Ask "which Connections do I have?" for a list.

Types:

- Relational: Postgres, MySQL, MariaDB, SQL Server, CockroachDB, TiDB, OceanBase, PGlite, Oracle, SAP HANA, Dameng DM8, KingbaseES and self-hosted libSQL.
- Files: SQLite and DuckDB.
- Cloud: Firebase, Spanner, MotherDuck, Turso and Cloudflare D1.
- Analytics: ClickHouse, StarRocks, Redshift, Databend, BigQuery, Snowflake, InfluxDB 3, Trino, Presto, Teradata and Cloudflare R2 SQL.
- Key-Value and Document: MongoDB, Redis and DynamoDB.
- Other: Kafka.

## Change or remove one

Ask in plain words: "the orders password changed", "let it write to orders", "remove orders". Changes apply from the next run.

## Access Level

| Access Level | The agent may |
| ------------ | ------------- |
| none | Not use it |
| read | Read only; writes are refused |
| read and write | Read and write, without asking |

Every Session reaches every Connection whose Access Level is not none.

Name the Access Level when you give the agent a database ("read only", "let it write"). If you don't, a new Connection gets read where the type offers it, and none where it doesn't. Ask the agent to change it at any time.

Read is offered only where the type's server enforces read-only. Redis, StarRocks, Databend, Turso, libSQL, Cloudflare D1, Trino, SAP HANA and Teradata offer none and read and write. Presto and Cloudflare R2 SQL offer none only, because no MCP server reaches them yet. The agent says why when you ask for a level the type does not offer.

<div class="callout warn">

Rows the agent reads go to the agent's provider. Give a production database read or none unless you want the agent to write there.

</div>

## Ask about your data

Ask a question, such as "compare user 42 in staging and prod". Each Connection queried shows a Result table; when two describe the same thing, a Comparison marks the fields that differ. Each has Copy JSON.

## When a Connection fails

The console checks each Connection every two hours. A Session that used a failing one shows a notice with the reason: ask the agent to fix it.
