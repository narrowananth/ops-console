# Text generators for titles, branches, commits and pull requests

**Status:** shipped
**Design:** none. Settings gets a Text generation tab in the Agents group, laid out like General's sections.

## Problem

The console writes some text in the background: a Session's title, the branch a commit lands on, a commit message the
operator left blank, and the title and description of a pull request. Today a Session's title is the first sentence of
its first message, replaced by the name Claude Code gave the conversation once the first run ends. The branch is the
commit message's words, the commit message is a list of file names, and the pull request text is a copy of the
commits. The title waits for a whole agent run, and only Claude Code names a conversation. The rest is never written by a
model, so it reads like a file list.

t3code lets the operator add a text generator: a model API that only writes text (OpenAI, Anthropic, OpenRouter, or any
OpenAI-compatible server such as Ollama or LM Studio), which is faster and cheaper than starting an agent. The operator
wants the same, with t3code's presets for how commits and pull requests are worded (`docs/user/text-generation.md`,
`apps/server/src/textGeneration/`, `apps/server/src/git/GitManager.ts` in t3code).

## Behavior

1. Settings › Text generation lists the operator's text generators and a **Text generator** choice: Default (the
   console's own text and the Session's agent, as today) or one of the generators. A fresh install has no generators
   and Default chosen.
2. Add generator offers four presets: OpenAI (`https://api.openai.com/v1`), OpenRouter
   (`https://openrouter.ai/api/v1`), Anthropic (`https://api.anthropic.com/v1`) and Custom (OpenAI-compatible), where the
   operator types the base URL, such as Ollama's `http://localhost:11434/v1`. A generator has an optional label, a base
   URL, an optional API key, the model it writes with, and an on/off switch.
3. A base URL must be `http` or `https`, at most 2048 characters, with no user name, password, query or fragment;
   anything else is refused with `validation_failed`.
4. The API key goes to the Keychain under `text-generator:<id>` and never into an answer, the database, a log or the
   browser. Answers carry `has_key` only. The key is masked wherever it would reach the operator (ADR 0004).
5. Changing a generator's base URL without typing a new key deletes the saved key: a saved key only goes to the
   endpoint it was saved for. Show models and Test with an unsaved base URL send no saved key either.
6. Show models lists the models the API serves, A→Z, each with its id and name. The list is kept in memory per
   generator and served again until Refresh, or until the generator's kind, base URL, key or label changes. Anthropic's
   list is read page by page, at most 10 pages.
7. Test sends one request, "Reply with OK.", to the generator's model, or, with none chosen, to the first listed model
   whose id holds `haiku`, `mini`, `flash` or `nano`, else the first listed model. Some APIs list models without
   checking the key, so only Test proves the key, endpoint and model. It answers with the model that replied, or the
   reason it failed.
8. A failed call names the generator (its label, the preset its base URL matches, else the host) and says why: it rejected the API key
   (401 or 403), could not find that model or endpoint (404), is rate-limiting requests (429), returned HTTP `<n>`, could
   not be reached, took too long to respond, returned a reply the console could not read, returned no text, or reached
   its output limit. An API's own error message is added, cut at 300 characters.
9. A generation call gives up after 2 minutes and a model list after 25 seconds. A redirect is refused, so a key never
   follows a redirect to another origin.
10. With a generator chosen, a new Session's first message gets its title from the generator, in the background, while
    the run starts. The title replaces the first-sentence title unless the operator renamed the Session meanwhile, and
    it is cut at a word within 52 characters like every Session title. The Claude Code name is not used then.
11. With a generator chosen, Commit with a blank message has the generator write the message from the staged files and
    patch: a subject of at most 72 characters with no trailing period, and an optional body. Commit on new branch with a
    blank message also asks it for the branch, and with a typed message asks it for a branch name from that message.
    The branch is `ops/<fragment>`: lowercase, hyphens, at most 64 characters, with `-2`, `-3` added when it is taken.
12. With a generator chosen, Create PR's title and description come from the generator, given the branch's commits,
    diff stat and patch against the base. The description is Markdown with `## Summary` and `## Testing` unless custom
    instructions say otherwise.
13. A writing style shapes commit messages and pull request text: **Repository conventions** (the default) reads the
    Repo's 20 newest commit subjects, its newest pull request titles on the Git host, and its `AGENTS.md` up to 20,000
    bytes, and asks the generator to follow them. **Conventional commits** asks for `type(scope): description` subjects
    and lowercases a capitalized first word after the colon when the generator ignores that. **Custom** sends the
    operator's own instructions, which may replace the default pull request body format.
14. Generated text is masked before it is kept or shown, as any text that reaches the operator.
15. A chosen generator that is off, removed, or whose call fails leaves the task to Default: the first-sentence title
    and Claude Code's name, the file-name commit message and `ops/<words>` branch, and the commits copied into the pull
    request. The failure is logged and shows on the generator's row in Settings until its next success. Nothing the
    operator started fails because of it.
16. Removing a generator deletes its Keychain item. With Default chosen, nothing changes from today. A choice that
    named it, the console's or a Repo's, inherits again.
17. **Source control** picks the generator for commit messages, branch names and pull request text apart from titles:
    Same as titles (the default), Default, or a generator.
18. **Session title instructions** (t3code's thread title instructions) add the operator's own rules to every title
    prompt, such as a language, a length or a prefix. Where they conflict with the built-in rules, including length and
    format, they win. Reset empties them.
19. A title prompt names the Session's Repo and tells the generator to leave the name out, since the inbox shows it
    beside the title.
20. A new Session's title is tried up to three times, 2 seconds then 4 seconds apart, all within 45 seconds. A refused
    key or a spent quota is not tried again. Only the last failure shows on the generator's row.
21. **Per-Repo settings** (t3code's project overrides): the pane's **Applying settings for** picker switches between
    Every Repo and one Repo. For a Repo, the text generator, the Source control generator, the writing style, the custom
    instructions and the Session title instructions each start on Inherit, which follows the console's value. Picking a
    value or saving instructions makes it the Repo's own. **Reset all** puts every field back on Inherit. The order is
    Repo, then console, then the built-in default. A Repo's generator that is off or removed falls back to the
    console's choice, then to Default. A Repo whose fields all inherit has no row.
22. **Regenerate title** (the Session's row menu, the open Session's menu, or a key bound to `session.regenerateTitle`, unbound by default as in t3code) sends
    the whole conversation to the Session's title generator: the first user message, later user messages sharing the
    rest of 8,000 characters newest first, then the agent's replies, marked as cut when they do not fit. The prompt asks
    for the durable subject across the conversation and keeps the previous title when it still fits. The new title
    replaces the old one unless the generator gave the same one back or the operator renamed the Session meanwhile;
    either answers `unchanged`. The menu item reads Regenerating… while it runs.
23. Regenerate title needs a text generator: with Default chosen for the Session's Repo it answers 409
    `invalid_state`, "Regenerate title needs a text generator." An archived Session, or one with no message yet, is
    refused the same way. A failed call answers 502 `upstream_failed` with the reason, cut at 300 characters.

## Settled

- **Scope of a generator**: titles, branch names, commit messages and pull request text. Agent runs, Reports, reviews
  and the agent's own `open_pull_request` text stay with the agent.
- **Kinds**: two protocols, `openai_compatible` (`/chat/completions`, `/models`, bearer key when one is set) and
  `anthropic` (`/messages` with `max_tokens` 8192, `/models` with `x-api-key` and `anthropic-version: 2023-06-01`).
  OpenAI, OpenRouter and Custom are presets of the first.
- **Choice**: one generator writes titles, and a second choice (Same as titles by default) writes commit messages,
  branch names and pull request text; each generator keeps its own model. A Repo may override either.
- **Default**: keeps today's text exactly. Commit, branch and pull request text were never written by an agent, so
  Default does not start one for them.
- **Prompt input limits** (t3code's): commit staged summary 6,000 characters and patch 40,000; pull request commits and
  diff stat 12,000 each and patch 40,000; title message 8,000; instructions 20,000.
- **Reply format**: the generator returns a JSON object (`title`; `subject`, `body`, `branch`; `branch`; `title`,
  `body`), read from the first balanced object in the reply.
- **Guards from t3code**: base URL check, the key only to the endpoint it was saved for, no redirects, timeouts, output
  limit refusal, error text cut at 300 characters, a model list cache keyed on the whole config. No others.

## Not required

- **Title refinement**: t3code titles again after the first turn when the first message was vague. Here the generator
  titles once, and Regenerate title covers the rest.
- **Pull request templates, conversation context and attribution** in the pull request prompt.
- **Voice cleanup and review guide choices**: the console has neither feature.

## Safety

No change to what the agent may do. The daemon sends the first message of a new Session, the staged patch of a commit,
and a branch's patch to the chosen generator's API, on the operator's choice of generator; with Default, nothing leaves
the Mac that did not before.

## Database

```sql
CREATE TABLE text_generators (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,            -- openai_compatible | anthropic
  label TEXT,
  base_url TEXT NOT NULL,
  model TEXT,                    -- the model it writes with; null until picked
  enabled INTEGER NOT NULL DEFAULT 1,
  has_key INTEGER NOT NULL DEFAULT 0, -- whether `text-generator:<id>` holds a key; the key itself is never here
  created_at TEXT NOT NULL
);
```

A Repo's own settings (migration 0086); a null column inherits:

```sql
CREATE TABLE repo_text_generation (
  repo_id TEXT PRIMARY KEY REFERENCES repos(id) ON DELETE CASCADE,
  generator_id TEXT,                -- a generator id, or 'default'
  source_control_generator_id TEXT, -- a generator id, or 'default'
  style TEXT,                       -- repo_conventions | conventional_commits | custom
  custom_instructions TEXT,
  title_instructions TEXT,
  updated_at TEXT NOT NULL
);
```

The console's choices are the `text_generation` setting:

```json
{ "generator_id": null, "source_control_generator_id": null, "style": "repo_conventions", "custom_instructions": "", "title_instructions": "" }
```

## API

### Common

`TextGenerator`:

```json
{
  "id": "3f0c…",
  "kind": "openai_compatible",
  "label": "OpenAI",
  "base_url": "https://api.openai.com/v1",
  "model": "gpt-5-mini",
  "enabled": true,
  "has_key": true,
  "last_error": null
}
```

- `label`: null when none; the UI then names it by preset or host.
- `last_error`: why the last generation failed, until the next success; memory only.

| Status | Error code          | When                                                   |
| ------ | ------------------- | ------------------------------------------------------ |
| 400    | `validation_failed` | bad body, base URL refused                              |
| 404    | `not_found`         | no generator with that id                              |
| 502    | `upstream_failed`   | the model API refused, failed or did not answer (Show models, Test) |

### `GET /text-generation`

`{ data: { generator_id, source_control_generator_id, style, custom_instructions, title_instructions, generators, repos } }`:
generators oldest first, `repos` the Repos with settings of their own. `PATCH /settings` with key `text_generation`
changes the console's choices.

### `GET`, `PUT`, `DELETE /text-generation/repos/:repo_id`

`RepoTextGeneration` is `{ repo_id, generator_id, source_control_generator_id, style, custom_instructions,
title_instructions }`, each null when inherited. `PUT` replaces the whole override (a field left out or null inherits)
and answers it; a generator id that does not exist is 400. `DELETE` is Reset all, 204. An unknown Repo is 404.

### `POST /sessions/:id/title/regenerate`

Scope `sessions`. 200 with `{ data: { outcome: "renamed" | "unchanged", title } }`; sends `session.updated` when
renamed. 409 `invalid_state` with Default chosen, an archived Session or no messages; 502 `upstream_failed`.

### `POST /text-generation/generators`

Body `{ kind, label?, base_url, api_key?, model?, enabled? }`. 201 with `{ data: TextGenerator }`.

### `PATCH /text-generation/generators/:id`

Body: any of `label` (null clears), `base_url`, `api_key` (empty string deletes it), `model` (null clears), `enabled`.
200 with `{ data: TextGenerator }`.

### `DELETE /text-generation/generators/:id`

204. Deletes the Keychain item. A choice that named it falls back to Default.

### `POST /text-generation/models`

Body `{ id?, kind?, base_url?, api_key?, refresh?, test?, model? }`. With `id` alone, the saved generator; with `kind`
and `base_url`, those unsaved values, using the saved key of `id` only when `base_url` is the saved one. 200 with
`{ data: { models: [{ id, name }], tested_model? } }`.

## UI

Settings › Text generation, in the Agents group:

- **Text generator**: a select of Default and each generator that is on. A failure note under it when the chosen one
  failed last.
- **Applying settings for**: Every Repo, or one Repo, A→Z; a Repo with settings of its own says so.
- **Source control**: Same as titles, Default or a generator.
- **Writing style**: Repository conventions, Conventional commits, Custom; Custom shows a text box for the
  instructions.
- **Session title instructions**: a text box with Save and Reset.
- For a Repo: every control offers Inherit, naming the console's value. Instructions show the console's until saved,
  then offer Inherit. Reset all.
- **Generators**: one row each with its name, base URL, model select, Show models, Test, on/off and Remove, and its last
  error. Add generator opens a form with the preset, label, base URL (Custom only), API key and Save. The key field
  shows "Saved in the Keychain" once one is kept; typing replaces it.
- Empty: "No text generators. Default writes titles, branches, commits and pull request text." Loading and error states
  as other panes.

## Rejected

- **The Session's agent for every task, as t3code's default does**: an agent run per commit message costs a run slot,
  tokens and seconds; the console never did it, so Default keeps today's text.
- **Generators in the settings JSON, as t3code keeps them**: a table lets add, edit and remove each be one row and one
  Keychain item.

## Glossary

- **Text generator**: a model API the console calls to write a Session's title, a branch name, a commit message or a
  pull request's text, with no agent run: OpenAI, Anthropic, OpenRouter or an OpenAI-compatible server. Its API key
  lives in the Keychain. When none is chosen, or the chosen one is off or fails, the console writes that text as it
  always has.
- **Writing style**: how a text generator words commit messages and pull requests: Repository conventions,
  Conventional commits or Custom.
- **Session title instructions**: the operator's own rules for generated Session titles, for every Repo or one.
- **Regenerate title**: writing a Session's title again from its whole conversation.

## ADR

- **ADR 0005 rewritten**: text generators take an API key the operator types, and the daemon calls their APIs itself.
  The design where the agent wrote every text and no typed keys were taken moves to Considered Options.

## Seams

- **Drivers against a stand-in API** (unit, local HTTP server): 3, 6, 7, 8, 9.
- **Daemon HTTP + SQLite with a fake Keychain and a stand-in API** (`backend/test/text-generation.test.ts`): 1, 2,
  4, 5, 10 to 23.
- **Browser** (`frontend/e2e/text-generation.spec.ts`): 18, 21. The Session menu item: `session-lifecycle.spec.ts`.

## Out of scope

- Voice transcript cleanup and review guides, which t3code also routes here: the console has neither.
- 1Password references for the key (`secrets-1password`).
