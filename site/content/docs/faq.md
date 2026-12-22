# FAQ

Short answers to the questions people ask first. Each links the page with the rest.

## What does it cost?

The console is free and open source under the MIT License. What the agent does is billed by its provider, under your own account there: a Claude, ChatGPT, Cursor or Google plan, or an API key. The [Usage](/docs/usage/) page shows what each account spent.

## Which agents does it run?

Claude Code, Codex, Cursor, Antigravity, Google Gemini, Grok and DeepSeek, each under an account you sign in to. See [Agent accounts](/docs/claude-accounts/).

## Can I use several accounts?

Yes. Add as many as you like for each agent. Auto-switch moves to another account when the active one nears its limit, and the Console relay signs every run in for you. See [Agent accounts](/docs/claude-accounts/#moving-between-accounts).

## Does my code or data go to the project?

No. Nothing goes to a server the project runs, and the console sends no telemetry or analytics. The agent's prompts and the files it reads go to that agent's provider, as when you use the agent on its own. [Data flow](/docs/data-flow/) lists every route, and the [privacy policy](/privacy/) has the short version.

## Where are my passwords and keys?

In your OS secret store: the Keychain on macOS, the Secret Service on Linux, Credential Manager on Windows. The agent gets a placeholder in place of each one, and every stored secret reads `[redacted]` wherever it would reach you. See [Secrets](/docs/secrets/).

## Can I use it from my phone or another computer?

Yes, once you turn on [Remote access](/docs/remote-access/) on the machine the console runs on, and pair the other device. Tailscale is the safer route. Each device gets only the Scopes you pick for it. There is no mobile app; use the browser.

## Can my team share one console?

No. Remote access serves one person's own devices. For a team, each person runs their own console.

## Does the agent ask before it runs a command?

Not in Full access, the default. Supervised, Auto-accept edits and Auto ask before the edits and commands that mode covers. A Fix starts only after you confirm its Report, and you merge every pull request yourself. See [Safety](/docs/safety/).

## Does it touch my production databases?

Only as far as the Access Level you give each [Connection](/docs/connections/): none, read, or read and write. Give a production database read or none unless you want the agent to write there.

## Which systems does it run on?

macOS 13.5 or later, Linux x64 or arm64 with glibc, and Windows 10 1809 or later. Alpine and Windows on Arm are not built. See [Platforms](/docs/platforms/).

## Do I need the desktop app?

No. The console runs as a small service, and `ops-console open` opens it in your browser. The [desktop app](/docs/desktop/) gives it a window of its own and updates itself.

## How do I get rid of it?

`ops-console uninstall` removes the install and keeps your data and logs. [Update and uninstall](/docs/update/) says how to remove those too.

## Where do I report a bug?

On the [issue tracker](https://github.com/narrowananth/ops-console/issues). Leave out secrets and customer data. `ops-console doctor` and the [Diagnostics](/docs/diagnostics/) tab help find what went wrong first.
