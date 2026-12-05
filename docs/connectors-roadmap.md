# Connectors roadmap

**Status:** draft, followed up one Connector at a time. Official documentation was read on 2026-11-26; nothing below has been run against the services.

The order in which new Connectors are built, shipped one at a time, each with a spec, tests and a release. Figma, Notion,
Shortcut, Render, Terraform and the Local tools are built (see Built). Next come three tracks in order: backend, front end and
DevOps; the mobile developer; then product manager and product designer. Figma is read only. Every other Connector supports
everything its vendor offers, reads and writes, with the writes asking first.

A Connector is for a service the console itself uses or that needs a one-click sign-in and a status. Any other MCP server can
already be added in Integrations without one, which is the route for local developer tools such as the Dart and Flutter server.

## Today

Twenty-one Connectors: Datadog, Jira, GitHub, GitLab, Bitbucket, Slack, Sentry, Shopify, slashdocs, Google Docs, Google Sheets,
Google Drive, four log sources (OpenTelemetry, CloudWatch, Loki, New Relic), Figma, which is read only, and Notion, Shortcut
Render and Terraform, whose changes ask. Jira's Atlassian server also reaches
Confluence. Database Connections cover Postgres, MongoDB, Redis, ClickHouse, Firebase and Kafka.

## The stack this plan assumes

Read from the console's own screens, not confirmed by the operator. Correct it and the order below changes.

- Java services on Spring, with actuator and Prometheus endpoints and Bruno API collections, so Postman is not in the stack.
- Bitbucket and Jira for code and tickets, Slack for alerts, Datadog and CloudWatch for logs, AWS (SSM parameters).
- Postgres, MongoDB, Redis, ClickHouse and Firebase databases.
- Android and iOS apps for Shopify stores, built from the same Repos, with Firebase behind them. Flutter is named by the operator.
- Figma for design.

## Rules for every item

1. One Connector per spec and per release. Order: spec, red test, build, run against the real service, pull request, version
   bump, release.
2. Figma is read only, by the operator's choice: its write tools depend on the plan and seat. Every other Connector offers
   all the tools its vendor's server or API offers.
3. Each spec sorts a Connector's tools into three classes. Read tools run. Write tools raise an Approval, as other writes to a
   service outside this Mac do, and `full` access skips it. Destructive tools always raise one, `full` included: deletes,
   production deploys and releases, and moving money. A tool the vendor adds later counts as destructive until the spec lists it.
4. Connector tools reach the operator's own chat runs only. Verify, Fix and pull request jobs keep their own tool set.
5. A sign-in that the vendor's client rules refuse leaves the Connector at `auth` with the reason. It is never worked around
   by borrowing another client's identity.
6. Secrets stay in the Keychain (ADR 0004). No token appears in a response, event or log.
7. The credential the operator gives must cover the writes. The Connector's pane names the permission to give (a key scope,
   a role), and a call the credential cannot make fails with the vendor's own message.
8. A vendor tool that can do anything by its arguments, such as AWS's `call_aws`, cannot be sorted by its name. Such a Connector
   starts read only, through the vendor's own switch, until a spec designs a classifier for its operations, as the console
   has one for SQL.

## Order

Three tracks, in this order: backend, front end and DevOps first; then the mobile developer (Android, iOS, Flutter); then
product manager and product designer. Steps 0 to 6 are built (see Built below).

| Step | Track | Connector | Why now | Route | Tools the agent gets |
| ---- | ----- | --------- | ------- | ----- | -------------------- |
| 7 | DevOps | AWS | SSM, ECS and cost reads beyond CloudWatch | Local MCP, read-only IAM role | Read only until a classifier exists (rule 8) |
| 8 | DevOps | PagerDuty | Incidents beside the Alerts, if PagerDuty is used | Hosted MCP | All tools, incident changes write |
| 9 | Front end | Vercel, Chromatic | Deploys and visual tests, each on demand | Hosted MCP | All tools, deploys destructive |
| 10 | Mobile | Firebase tools | Crashlytics issues and events for the mobile apps | Local MCP (`firebase mcp`) | All tools, Remote Config publish destructive |
| 11 | Mobile | Google Play | Crash and ANR rate, reviews, releases for Android | Console bridge, service account | Reads, review replies, release edits destructive |
| 12 | Mobile | App Store Connect | Builds, TestFlight, reviews for iOS | Console bridge, API key | Reads, review replies, submission destructive |
| 13 | Mobile | CI for the mobile apps | Failed builds: Bitrise or Codemagic, whichever is used | Bitrise MCP, or a bridge | All tools, build triggers and aborts write |
| 14 | Product and design | PostHog, Linear, Zeplin, Stripe | Product data, tickets, design handoff, payments, each on demand | Hosted or local MCP | All tools, money destructive |

Items 7 to 14 are proposals. Each needs a yes from the operator that the service is in use before its spec is written. Flutter
and Dart have no Connector: their local server is added as an MCP server in Integrations (see Not planned).

## Built

Steps 0 to 6 are built; each spec holds the design. What is still open is a run against the real service.

- **Tool classes** (`agent/tool-classes.ts`): a server's policy is `read-only` (Figma) or `ask` (Notion, Shortcut, Render,
  Terraform). A write asks in every Access mode but `full`; a delete and any tool no class places ask in every mode.
- **Figma**, read only through a Read list of 29 reads. Open: sign in against Figma and make a real read. Spec:
  [figma-connector](specs/figma-connector.md). Documentation:
  [guide](https://help.figma.com/hc/en-us/articles/32132100833559-Guide-to-the-Figma-MCP-server),
  [developer docs](https://developers.figma.com/docs/figma-mcp-server/), [MCP catalog](https://www.figma.com/mcp-catalog),
  [REST API](https://developers.figma.com/docs/rest-api/).
- **Notion**, Connect and the classes. Open: sign in against Notion and make a real read and write. Spec:
  [notion-connector](specs/notion-connector.md). Documentation:
  [get started](https://developers.notion.com/docs/get-started-with-mcp),
  [supported tools](https://developers.notion.com/guides/mcp/mcp-supported-tools),
  [OAuth for MCP clients](https://developers.notion.com/guides/mcp/build-mcp-client),
  [request limits](https://developers.notion.com/reference/request-limits),
  [REST API](https://developers.notion.com/reference/intro).
- **Shortcut**, Connect and the word rule. Open: sign in against Shortcut and make a real read and write. Spec:
  [shortcut-connector](specs/shortcut-connector.md). Documentation:
  [MCP server](https://www.shortcut.com/help/integrations/mcp-server/), [REST API v3](https://developer.shortcut.com).
- **Render**, Connect, the key handling and the lists. Open: run against a real Render account. Spec:
  [render-connector](specs/render-connector.md). Documentation: [MCP server](https://render.com/docs/mcp-server),
  [API keys](https://render.com/docs/api-keys), [REST API](https://render.com/docs/api),
  [server repository](https://github.com/render-oss/render-mcp-server), [mcp-remote](https://github.com/geelen/mcp-remote).
- **Terraform**, Connect, the token handling and the lists. Open: run against a real HCP Terraform token. Spec:
  [terraform-connector](specs/terraform-connector.md). Documentation:
  [Terraform MCP server](https://developer.hashicorp.com/terraform/mcp-server).
- **Local tools on this Mac** and the programs Connectors run, listed under On this Mac and Used by Connectors. Specs:
  [local-tools-on-this-mac](specs/local-tools-on-this-mac.md),
  [connector-programs-on-this-mac](specs/connector-programs-on-this-mac.md).

## 7. AWS read

- Route: AWS Labs' API server (`awslabs.aws-api-mcp-server`) run with `READ_OPERATIONS_ONLY=true` and a read-only IAM
  role. Its one tool, `call_aws`, runs any AWS CLI command, so its name cannot say read from write (rule 8). Writes wait for a
  classifier of AWS operations. Its page says an official AWS-managed server supersedes it, so the spec picks between them after reading the
  managed server's endpoint and read-only setting, which its page does not state.
- Documentation:
  - [AWS MCP servers index](https://awslabs.github.io/mcp/)
  - [API server](https://awslabs.github.io/mcp/servers/aws-api-mcp-server)
  - [AWS-managed server](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/mcp-server.html)

## 8. PagerDuty

- Route: hosted MCP at `https://mcp.pagerduty.com/mcp` (US) or `https://mcp.eu.pagerduty.com/mcp` (EU).
- Sign-in: OAuth 2.1 without dynamic client registration. A client identified by a metadata document, which Claude Code
  is after a PagerDuty admin installs its app, or the operator's own OAuth app.
- Tools: all groups. `browse_*` tools read, `manage_incidents` and the other `manage_*` tools write. The URL option
  `?tool_groups=read-only-tools` stays available for an operator who wants a read-only PagerDuty. The `ai-agents` group needs
  PagerDuty Advance.
- Documentation: [PagerDuty MCP server](https://docs.pagerduty.com/ai-automation/advance/pagerduty-mcp-server)

## 9. Front end

On demand, each after a yes. Each offers all its tools under the classes of rule 3.

- Vercel: hosted MCP at `https://mcp.vercel.com`, OAuth, only for clients Vercel has approved.
  [Docs](https://vercel.com/docs/mcp)
- Chromatic: hosted MCP at `https://mcp.chromatic.com/mcp`, mostly read tools, one write tool, `chromatic_mutate`.
  [Docs](https://www.chromatic.com/docs/mcp)

## 10. Firebase tools (Crashlytics)

- Route: Firebase's local MCP server, `npx -y firebase-tools@latest mcp`, using the same login as the Firebase CLI.
- Read-only mode: none. The classes decide what asks: `crashlytics_update_issue` and `crashlytics_create_note` write,
  `crashlytics_delete_note` and `remoteconfig_update_template` are destructive, because a Remote Config publish changes
  every installed app.
- Read tools: `crashlytics_get_issue`, `crashlytics_list_events`, `crashlytics_get_report`,
  `crashlytics_batch_get_events`, `crashlytics_list_notes`, `remoteconfig_get_template`, `auth_get_users`,
  `firestore_get_document`, `firestore_query_collection`. The Firestore and Auth tools read data of the Firebase
  Connections, so the spec decides whether they belong here or stay with those Connections.
- Documentation: [Firebase MCP server](https://firebase.google.com/docs/ai-assistance/mcp-server)

## 11. Google Play reporting

- Route: a console bridge on the Play Developer Reporting API (crash rate, ANR rate) and the Publishing API (reviews,
  tracks), with a service account invited to the Play Console with read permissions.
- Not found in the pages read: the OAuth scope URL and the reporting API host. Both are read before the spec.
- Tools: reads (crash rate, ANR rate, reviews, tracks), a review reply as a write, and release or track edits as
  destructive, since a production release reaches every user.
- Facts read: the reviews API returns only reviews with comments, from production versions, from the last week. Review
  reads allow 200 per hour per app.
- Documentation:
  - [Publishing API, getting started](https://developers.google.com/android-publisher/getting_started)
  - [Reporting API overview](https://developers.google.com/play/developer/reporting/overview)
  - [Metric sets](https://developers.google.com/play/developer/reporting/metricset-intro)

## 12. App Store Connect

- Route: a console bridge on the App Store Connect API, with an API key and a signed token.
- Tools: reads, a review response as a write, and a submission for review or a release as destructive.
- Not verified: Apple's documentation pages did not load in the research (they render in the browser), so the key
  roles, the endpoints for builds, TestFlight and reviews, and the token rules are all unread. No Apple-shipped
  App Store Connect MCP server was found, which a site search could still change. Read these pages by hand before the spec.
- Documentation: [App Store Connect API](https://developer.apple.com/documentation/appstoreconnectapi)

## 13. CI for the mobile apps

Pick the one the team uses, or neither.

- Bitrise: an official MCP server at `mcp.bitrise.io` with OAuth or a personal access token. Its page names Claude Code
  as a client. All its tools are offered; a build trigger or abort is a write. The tool list and any read-only option are in its repository,
  which was not read. [MCP page](https://docs.bitrise.io/bitrise-platform/ai/bitrise-mcp.md),
  [API](https://docs.bitrise.io/en/api.html)
- Codemagic: a REST API with a personal token in the `x-auth-token` header. No MCP server found, so a bridge on the
  build reads. [REST API](https://docs.codemagic.io/rest-api/codemagic-rest-api/)

## 14. Product and design

On demand, each after a yes. Each offers all its tools under the classes of rule 3. Figma, the design source, is built (item 1).

- PostHog: hosted MCP, OAuth or a personal key, `?readonly=true` removes write tools, 480 requests a minute.
  [Docs](https://posthog.com/docs/model-context-protocol)
- Linear: hosted MCP with dynamic client registration and a read-only address,
  `https://mcp.linear.app/mcp/readonly`. Low priority while Jira is the ticket system.
  [Docs](https://linear.app/docs/mcp)
- Zeplin: a local server with a personal token, read data only. [Docs](https://support.zeplin.io/en/articles/11559086-zeplin-mcp-server)
- Stripe: hosted MCP, OAuth or an agent key. Its `send_money`, `transfer_money` and `convert_currency` tools are
  destructive. Stripe stops accepting restricted API keys for MCP on 2027-01-11, and has no
  read-only server mode, only separate read and write tools. [Docs](https://docs.stripe.com/mcp)

## Not planned

- Postman: the stack uses Bruno, and Postman's MCP page returned 404.
- Miro: its MCP page returned 404 and no replacement was found.
- Kubernetes: no official MCP server turned up in the research.
- Storybook's MCP addon: its documentation page returned 404, and it runs locally for development.
- Dart and Flutter MCP server: it is a local developer tool with no sign-in. Add it as an MCP server in Integrations
  ([docs](https://docs.flutter.dev/ai/mcp-server)).
- Fastlane: a local CLI the agent can run in a Session, not a service to sign in to.

## What each item needs from the operator

A sign-in in their own browser for Figma, Notion, Shortcut and PagerDuty; an API key for Render; an API token for
Terraform and Zeplin; a service account for Google Play; an App Store Connect key for the iOS reads. The console cannot create
any of these, and none is requested until that item's turn.
