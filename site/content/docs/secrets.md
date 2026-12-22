# Secrets

Where the console keeps passwords, keys and tokens, how the agent works with them without seeing them, and where they read `[redacted]`.

## Where secrets live

Every secret the console stores goes to your OS secret store, under the service `ops-console`: the login Keychain on macOS, the Secret Service (GNOME Keyring or KWallet) on Linux, and Credential Manager on Windows. The console calls it the Keychain on every OS. No secret goes to the database, a log file or the browser. See [Platforms](/docs/platforms/#secrets-and-the-keychain) for what differs on each OS.

That covers:

- Connection passwords, tokens and service-account keys;
- MCP Server variables, and the keys and tokens of Connectors;
- sign-ins the console makes, such as Google's;
- a [text generator's](/docs/text-generation/) API key and an account's [custom endpoint](/docs/account-settings/#custom-endpoint) key;
- your sudo password, while [Administrator access](/docs/administrator-access/) is on.

The console reads a secret at the moment it needs it and holds it in memory only for that call.

## The Masked field

When the agent needs a password or key you have to type, the Session shows a Masked field. The value goes to the console, never to the agent, the transcript or a log.

## Secret placeholders

The agent gets a placeholder such as `{{secret:1}}` in place of a secret: one you typed in a Masked field, or one the console found in a file, page or Keychain item the agent asked it to read. The console swaps the value back in only inside a call it runs itself, such as checking or saving a Connection. The agent can save a Connection with your password and never read the password.

## Masking

Every stored secret reads `[redacted]` wherever it would reach you or a Git host:

- pages, the transcript and tool output;
- the Action Log and the console's log;
- Terminals output;
- pull request text and comments the console posts;
- every device paired through [Remote access](/docs/remote-access/).

Masking never stops a call; only what you see changes. It does not cover Browser panel screenshots and pages, binary files, or data at rest such as the agent's own transcripts.

## What masking does not stop

A run's commands run as you. A run can read a secret file or a credential of its own with a command, and send it anywhere. Choose the Access mode for what a Session can reach. See [Safety](/docs/safety/).

## Remove a secret

Deleting a Connection, removing an MCP Server, removing an account or disconnecting a Connector deletes its secrets from the store. To remove everything, see [Privacy and cleanup](/docs/privacy-and-cleanup/).
