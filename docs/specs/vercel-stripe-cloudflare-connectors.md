# Vercel, Stripe and Cloudflare Connectors

**Status:** shipped
**Open:** these come from the vendors' documentation read on 2026-12-11 and have not been checked against the running services. Vercel's server is at `https://mcp.vercel.com` and accepts only clients it has reviewed (Claude Code is one) or clients that send a Client ID Metadata Document. Stripe's is at `https://mcp.stripe.com`; its refresh tokens expire after 14 days, and from 2027-01-11 it refuses secret keys and restricted keys not made for agents. Cloudflare's API server is at `https://mcp.cloudflare.com/mcp` and is in Code Mode by default. It is also unknown whether Stripe and Cloudflare let the console register its own client. Wherever a server turns the console away, the sign-in goes on through Claude Code, so Connect works either way; only which sign-in each server ends up on is open. Stripe does not publish its tools' input names: the Action Log shows a call's `method` and `path` inputs if it has them, and otherwise only the tool name.
**Design:** the Connector pane of Integrations (`design/ops-console.html`), as for Notion and Figma: one numbered sign-in step, then Disconnect.

## Problem

The operator hosts sites on Vercel, runs DNS, Workers and other infrastructure on Cloudflare, and takes payments with Stripe. A Session debugging a failing route needs to see a deployment and its logs, a Worker or DNS record, or a charge and its events. Today the operator copies these in from three dashboards. All three vendors run hosted MCP servers, but the console has no Connector for any of them: no one-click sign-in and no status.

## Behavior

### Connectors

1. Integrations lists Vercel, Cloudflare and Stripe as Connectors under Run & ship, each with status `off`. The group's subtitle reads "Hosting, deploys, payments and storefronts".
2. Connect takes no body. It registers the Connector's MCP Server in the Claude Code home and every Claude account if it is missing, and turns it back on if it was turned off. Vercel's is `vercel` at `https://mcp.vercel.com`, Stripe's is `stripe` at `https://mcp.stripe.com`, and Cloudflare's is `cloudflare` at `https://mcp.cloudflare.com/mcp`. It signs in as [integrations-for-every-account](integrations-for-every-account.md) describes: the Daemon sign-in first, then Claude Code's browser sign-in when the server turns the console's client away. The operator types nothing in the console. The status follows the server's.
3. Vercel accepts only clients it has reviewed, so its Connect goes on with Claude Code's sign-in in each Claude account. The row reads "Claude Code keeps this sign-in in each Claude account" and offers Sign in for the other accounts.
4. A sign-in the operator does not finish within 5 minutes is stopped and reads `auth`, and Cancel stops one that is still waiting. Disconnect removes the server and its stored state, the console's own sign-in included, and signs the operator out of nothing at the vendor. A server turned off in Integrations reads `fail`, for example "stripe is turned off in MCP servers", and Connect turns it back on.
5. When the sign-in expires (Stripe's after 14 days), the next check reads `auth`, the Health check raises its alert as it does for any Connector, and Reconnect signs in again.
6. Every Session's runs, a PR Session's Rounds included, can call every tool of the three servers, including any tool a vendor adds later. A Verification, a Fix and a Reply in thread do not start them.

### Calls

7. A call follows the Session's Access mode, as any MCP tool's does. The console refuses no tool and asks nothing of its own.
8. Each call writes an Action Log row before it runs, with the tool and its main inputs, capped and redacted, as for Notion. Two tools get rules of their own:
   - Every Stripe call shows only its `method` and `path` inputs, never a body, name or email. Stripe does not list which of its tools write, so the rule covers them all.
   - Cloudflare's `execute` shows the first 120 characters of its code, redacted, and the account it acts on.
9. A call to one of these vendors' servers under another name (a claude.ai connector, whose name may carry more words after the vendor's, or a plugin, in any case) is logged the same way.
10. A vendor may refuse a call: a missing permission, a plan without the feature, a rate limit. The agent receives the vendor's message as a tool error, and the Connector's status does not change. Stripe asks for refunds and money moves to be confirmed in its Dashboard, and that is Stripe's own step.
11. What must not regress: the other Connectors, the MCP servers page, and Sessions while these are not connected. No server starts, and the agent is told nothing about them.

## Settled

- **Group**: all three go in Run & ship, after Terraform, Jenkins and AWS. The group's subtitle adds payments.
- **Cloudflare in Code Mode**: the API server's default address, with two tools, search and execute, over the whole API. One tool per endpoint (`?codemode=false`) would put thousands of tools in every run's context.
- **One Cloudflare server**: only the API server. Its per-product servers (Observability, Workers Bindings, Builds, DNS Analytics and the rest) are deprecated in favour of it. The Docs, Containers, Browser Run, DEX and CASB servers are not registered.
- **Stripe signs in with OAuth only**: no key field. Stripe refuses secret keys from 2027-01-11, and its local `@stripe/mcp` package is deprecated.
- **Sign-in**: whatever each server allows, following [integrations-for-every-account](integrations-for-every-account.md): the Daemon sign-in where the console's client is let in, otherwise Claude Code's own.
- **Action Log**: every Stripe call logs its `method` and `path` inputs only, and Cloudflare's `execute` its `code`, capped at 120 characters and redacted, and its `account_id`. Everything else uses Notion's rule.
- **Server names**: the console's servers are `vercel`, `stripe` and `cloudflare`. A claude.ai connector's name for the same vendor's server (`claude_ai_<vendor>`, with or without more words after it) or a plugin's, in any case, is logged as the console's server is.
- **Migration**: one, `0065_connector_vercel_stripe_cloudflare`.

## Not required

- **Choosing a Vercel team or project at Connect.** The agent picks one with Vercel's tools.
- **Stripe connected accounts** (the `Stripe-Account` header) and agent API keys.
- **Read-only modes.** None of the three offers one through OAuth.
- **Cloudflare's other servers** and an API token field.
- **Enforcing the vendors' limits.** The console shows what each vendor answers.

## Safety

In Session runs the agent gains Vercel's, Stripe's and Cloudflare's tools; in a Verification, a Fix or a Reply in thread it gains none. Each credential is the operator's own OAuth sign-in, with the scopes chosen at sign-in, so what those scopes do not allow fails. A call runs as the Access mode allows, with no ask of the console's own. In Full access, the default, text from a deployment log, a Stripe object or a pull request can steer a write: a redeploy, a DNS change, a Stripe update. Every call has an Action Log row before it runs, and a Stripe write's body never reaches the log. The sign-in is the console's Daemon sign-in in the Keychain, or Claude Code's own; the console keeps no other credential.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES
  ('vercel', 'off', '{}'),
  ('cloudflare', 'off', '{}'),
  ('stripe', 'off', '{}')
ON CONFLICT DO NOTHING;
```

Migration of existing rows: none.

## API

### `GET /connectors`

Returns the three in the fixed order, after Terraform and before Jenkins: Vercel, Cloudflare, Stripe. Their `via` reads "Vercel MCP", "Cloudflare MCP" and "Stripe MCP". Each config is an empty object, and a `PATCH` with any field answers `validation_failed`.

### `POST /connectors/{vercel|cloudflare|stripe}/connect`, `DELETE …/sign-in`, `DELETE …/credentials`

Connect, Cancel and Disconnect, as for every Connector. Connect takes no body.

## UI

- **Connector pane**, one for each: the brand icon, one numbered step "Sign in to Vercel" (or Cloudflare, or Stripe) with Connect, then the status and Disconnect. A note under the step:
  - Vercel: "Sessions can read your teams, projects, deployments and their logs, and search Vercel's docs."
  - Cloudflare: "Sessions can search Cloudflare's API and call it with the permissions you grant at sign-in. Some features need a paid Workers plan."
  - Stripe: "Sessions can read your Stripe account and change it through Stripe's API. Stripe asks you to confirm refunds and money moves in its Dashboard. The sign-in lasts 14 days; Reconnect after that."
- **Run & ship group**: its subtitle reads "Hosting, deploys, payments and storefronts".
- **States**: off, waiting for sign-in (with Cancel), connected, `auth` with the reason (an expired or refused sign-in), and `fail` when the server is turned off.

## Rejected

- **Cloudflare with one tool per endpoint**: thousands of tools in every run's prompt.
- **Cloudflare's per-product servers**: deprecated by Cloudflare.
- **A Stripe secret or restricted key**: Stripe refuses them from 2027-01-11, and a key would have to be stored and passed in a header.
- **Stripe's local `@stripe/mcp`**: deprecated, and it gets no security fixes.
- **The whole Stripe write in the Action Log**: its body can hold customer details.
- **Restricting only `stripe_api_write`**: Stripe's other tools, such as `setup_recipient`, take names and emails, and Stripe does not list which tools write.
- **Tool classes**, where a write asks: runs are never blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

- **Connector**: Vercel, Cloudflare and Stripe join the list.

## ADR

None.

## Seams

- **Action Log summary** (unit): 8, 9.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 6, 7.
- **Connector list, Connect, fallback to Claude Code's sign-in, Cancel and Disconnect** (backend + SQLite, over HTTP, fake MCP server): 1 to 5, 11.
- **Pane** (frontend e2e, API mocked): 1, UI states.
- **A real sign-in and one read on each of Vercel, Stripe and Cloudflare** (the operator's accounts, by hand): 2, 3, 5, 10.

## Out of scope

- Choosing a Vercel team or project, Stripe connected accounts, Cloudflare's other servers, API keys or tokens, and read-only modes.
