# Connections

Let the agent query your databases. You add, change and remove Connections by asking the agent in a Session; there is no Connections page.

## Add a Connection

1. In any Session other than a PR Session, ask: "add the orders Postgres on localhost:5432, read only".
2. Type the password in the masked field the Session shows. The agent never sees it.
3. The agent checks the login with one read, then saves the Connection. It saves nothing if the check fails.

The agent can also take a login from a file such as `.env`, or find databases already running on your machine, in Docker or installed. Ask "which Connections do I have?" for a list.

Types: Postgres, MongoDB, Redis, ClickHouse, Firebase and Kafka.

## Change or remove one

Ask in plain words: "the orders password changed", "let it write to orders", "remove orders". Changes apply from the next run.

## Access Level

| Access Level | The agent may |
| ------------ | ------------- |
| none | Not use it |
| read | Read only; writes are refused |
| read and write | Read and write, without asking |

Every Session reaches every Connection whose Access Level is not none.

<div class="callout warn">

Rows the agent reads go to the agent's provider. Give a production database read or none unless you want the agent to write there.

</div>

## Ask about your data

Ask a question, such as "compare user 42 in staging and prod". Each Connection queried shows a Result table; when two describe the same thing, a Comparison marks the fields that differ. Each has Copy JSON.

## When a Connection fails

The console checks each Connection every two hours. A Session that used a failing one shows a notice with the reason: ask the agent to fix it.
