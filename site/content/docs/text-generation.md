# Text generation

Pick a model API to write Session titles, commit messages, branch names and pull request text. A generator is faster and cheaper than an agent run.

## Add a generator

1. Open Settings › Text generation and press Add generator.
2. Pick OpenAI, OpenRouter, Anthropic, or Custom for any OpenAI-compatible API, such as Ollama at `http://localhost:11434/v1`.
3. Paste the API key, if the API needs one. Show models lists what the API serves; pick one.
4. Press Test. It sends one tiny request and proves the key, the address and the model together.

The key goes to your OS secret store and never comes back to the page. Changing a generator's address without typing a new key deletes the saved key, so a key only ever goes where you saved it for.

## Choose what it writes

| Setting | Does |
| ------- | ---- |
| Text generator | Writes Session titles. Default keeps the console's own text |
| Source control | Writes commit messages, branch names and pull request text: Same as titles, Default, or another generator |
| Writing style | Repository conventions (reads the Repo's recent commits, pull request titles and `AGENTS.md`), Conventional commits, or Custom instructions |
| Session title instructions | Your own rules for titles, such as a language or a prefix |

Applying settings for picks Every Repo or one Repo. A Repo's fields start on Inherit.

## What uses it

- A new Session's title, written in the background while the run starts, unless you rename the Session first.
- Commit with a blank message, and the branch name for Commit on new branch.
- Create PR's title and description.
- Regenerate title in a Session's menu, which reads the whole conversation.

A generator that is off, removed or failing leaves the task to Default, and nothing you started fails. The last failure shows on the generator's row until it works again. Generated text is masked like any text that reaches you.
