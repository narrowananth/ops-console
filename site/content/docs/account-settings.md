# Account settings

Give one agent account its own name and colour, endpoint, program, launch arguments, environment and models. Every field starts empty, and an empty field keeps the agent's default.

Open an account's row menu in Settings › Accounts and pick Settings.

## Name and colour

A display name (up to 60 characters) replaces the email on the account's card, the Usage page and the sidebar's usage card. An accent colour paints the account's badge and its bars on [Usage](/docs/usage/). The badge shows two initials from the name.

## Custom endpoint

Claude Code, Codex and DeepSeek accounts can send to an endpoint of your own:

| Agent | The endpoint speaks | Base address ends before |
| ----- | ------------------- | ------------------------ |
| Claude Code | Anthropic's Messages API | `/v1/messages` |
| Codex | OpenAI's Responses API | `/responses` |
| DeepSeek | OpenAI-compatible chat completions | `/chat/completions` |

Pick how the endpoint takes its key (`x-api-key` or `Authorization: Bearer`) and paste the key, which a local server may not need. The key goes to your OS secret store and only ever to the address it was saved for.

An account with an endpoint shows a CUSTOM ENDPOINT chip, reads no usage, and every run on it goes through the Console relay. Runs on other accounts never land on it.

## Program

An absolute path to the agent's program, such as a Claude Code, `codex` or `cursor-agent` build of your own. Save checks that it runs. Leave it empty to use the one the console installs.

## Launch arguments

Flags added to the agent's command line at every run, up to 4,000 characters. A flag the console sets itself, such as the model or the permission mode, is refused with its name.

## Environment

Variables for every process the console starts for the account: its runs, sign-ins and checks. Turn on Secret for a value that belongs in your OS secret store; the page then shows it masked, with Replace and Delete. Names the console sets itself, such as `HOME`, `PATH` and `OPS_CONSOLE_*`, are refused.

## Custom models

Model ids the agent's own list lacks, each with an optional name and the efforts it takes. They show in the model picker, tagged Custom. A Session on a custom model runs only on the accounts that list it.

## Check timeout

How long, from 5 to 300 seconds, the account's usage read, sign-in check and model list may take.

Settings apply from the next run, sign-in or check. Removing an account deletes its settings and its secrets; signing out keeps them.
