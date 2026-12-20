# Google Connectors

Let the agent read your Google Docs, Sheets, Drive and Gmail, and edit Docs and Sheets. One Google sign-in serves every agent and account.

## Connect

1. Open Integrations and press Connect on Google Docs, Google Sheets, Google Drive or Gmail.
2. Pick the Google account in your browser.
3. If Google says "Google hasn't verified this app", click Advanced, then Go to Ops Console, then Allow.

Each Connector signs in on its own, so you can connect Sheets without Drive, or use a different account for each.

## What the agent can do

| Connector | Permission | Tools |
| --------- | ---------- | ----- |
| Google Docs | Read and edit | `get_document`, `create_document`, `append_text`, `replace_text` |
| Google Sheets | Read and edit | `get_spreadsheet`, `get_values`, `update_values`, `append_values`, `create_spreadsheet` |
| Google Drive | Read only | `search_files`, `get_file`, `read_file` |
| Gmail | Read only | `search_messages`, `read_message`, `read_thread`, `list_labels` |

Docs and Sheets open files by link or id; connect Drive to find files by name. Drive cannot delete or share, and Gmail cannot send, draft, label or delete. Attachments show by name and size only.

<div class="callout">

Gmail's permission is restricted, and Google has not verified the console for it yet. Until then, only the test users of the console's Google project can connect Gmail.

</div>

## Your token stays private

The refresh token stays in your OS secret store. The agent never sees it: a helper process gets short-lived access tokens and makes each call to Google.

## Disconnect

Disconnect deletes the token and revokes it at Google, unless another Google Connector uses the same account. You can also remove Ops Console on your [Google account's third-party access page](https://myaccount.google.com/connections).

## Troubleshooting

| What you see | What to do |
| ------------ | ---------- |
| Google blocks the app on a work account | Ask your Workspace admin to allow the client ID the sign-in shows |
| "<name> needs signing in again" | Press Connect again |
| "Google sign-in is not set up in this build" | Use a release build; a build from source needs its own Google client, see [Run from source](/docs/develop/) |
| "<name> sign-in did not finish within 5 minutes" | Press Connect and finish sooner |
