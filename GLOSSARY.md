# Ops Console

A local console where an operator watches services, reviews what the agent found, and has it fix an Alert's
code once they confirm the Report.

## Language

### People and agent

**Operator**:
The engineer using the console. They confirm a Report before its Fix starts and pick each Session's Access mode.
_Avoid_: user, admin

**Agent**:
A coding agent the console runs on the operator's machine through its own SDK or CLI, with the tools and connections
the console grants it. The console signs accounts in for Claude Code, Codex, Google Gemini, Grok, DeepSeek, Antigravity
and Cursor, and runs Sessions on each of them, every one with its Agent driver. A Session's model names its agent, and a
Session moves to another agent when the operator picks that agent's model or its own agent has no account with room.
_Avoid_: bot, AI, Claude (for the agent in general)

**Agent driver**:
What runs one agent for the console: it runs each attempt of a run, turns the agent's own events into steps, parts,
Approvals and usage, and says which of the console's features the agent supports (edit with file rewind, warm start).
The console offers a feature in a Session only where its agent's driver supports it.

**Harness agent**:
An agent with no program of its own the console can drive, run on a Harness instead: Claude Code by default, or Codex.
The Console relay sends its requests to the agent's provider on the agent's account, translated from the program's API.
Google Gemini, Grok, DeepSeek and Antigravity are harness agents. A harness agent's run gets every integration and the
console's own tools as a Claude run does, and its runs are counted in tokens only. Antigravity's model ids carry
`antigravity-` before Google's, so a model names its agent alone.
_Avoid_: proxied agent, translated agent

**Harness**:
The agent program a Session's runs go through: Claude Code, Codex or Cursor. A Session takes the one picked in Runs on,
else its agent's own (Codex for Codex, Cursor for Cursor, Claude Code for the rest), and keeps it when it moves to an
agent the Console relay can carry there, so its conversation stays in one store. Claude Code and Codex carry every agent
but Cursor; Cursor carries only itself.
_Avoid_: host, runner, program (in the UI it reads Runs on)

**Handoff**:
The earlier turns a run gets when its Session moved to a Harness whose store has not seen them: items (each message, text,
question, step and changed file) picked by priority to fit Handoff size and the room the new model has, written in time
order with their ids, with the ids of the items left out for the agent to read with `read_session`. It costs no model
call.

**Handoff size**:
The most tokens a Handoff may take, 1,024 to 64,000, 16,000 by default, set in Settings › Chat.

**Agent account**:
An account an agent runs on, named by its email: a Claude account for Claude Code, a ChatGPT account for Codex, a Google
account for Gemini and Antigravity, an xAI account for Grok, an API key for DeepSeek, a Cursor account for Cursor.
Claude Code's sign in through its own CLI, and Cursor's through `cursor-agent login` in the account's own folder; the
others through the console's own sign-ins, ported from CLIProxy, in this browser or by a link, and their tokens stay in
the Keychain. One account is active at a time across the agents with a driver; new Sessions start on its agent, and Auto-switch and Smart usage move the active account across those agents. A running Session moves to another of its agent's accounts on a limit, and to another agent once its agent has none with room; a Session also moves when the operator picks another agent's model (`docs/specs/cross-agent-sessions.md`).

**Account settings**:
What one Agent account runs with beyond its sign-in: its Display name and Accent colour, Custom endpoint, Program,
Launch arguments, Check timeout, Custom models and Environment. Empty settings keep the agent's defaults. t3code calls
an account with these a provider instance.
_Avoid_: instance, provider instance, profile

**Display name**:
The name an Agent account shows by, in place of its email; the email stays beside it.

**Accent colour**:
An Agent account's `#RRGGBB` colour: its badge of initials and its colour on Usage.

**Launch arguments**:
Arguments added to an agent's CLI at every run of one account, split as a shell splits them. Flags the console sets
itself for that agent are refused.

**Custom endpoint**:
An API an Agent account's runs reach in place of the agent's own service, always through the Console relay, which adds
the endpoint's key from the Keychain. An account with one counts as signed in by it.
_Avoid_: base URL override, proxy

**Custom model**:
A model id the operator added to an Agent account. It shows in the picker under its agent, and a Session on it runs only
on accounts that list it.

**Check timeout**:
How long the console waits on one account's usage read, sign-in status check and model list.

**ChatGPT account**:
An Agent account for Codex, signed in by the console's own sign-in in this browser or with a device code. Its tokens stay
in the Keychain and the daemon; the Console relay sends a run's requests to ChatGPT's Codex backend with them, for a
Codex run or a Claude Code run on a GPT model alike.

**Codex home**:
The one Codex folder every Codex run shares, holding the Codex threads. A ChatGPT account only lends its tokens to a
run, so a thread carries on whichever account runs it.

**Claude account**:
An Agent account on a Claude subscription. Each is added once. Claude Code runs under the active one; through the
Console relay each request goes on the account the switching rules pick at that moment.

**Disabled account**:
An Agent account the console never starts or moves a run onto: Use, Smart usage, Auto-switch and the
retry after a limit all skip it. It stays signed in, and a run already going on it finishes.

**Account usage**:
The tokens, estimated cost, runs and subagents the console recorded for each Claude account, by day
and work. Runs through CLIProxy count as CLIProxy. Runs with no account the
console can name (from before it was recorded) count as Not attributed. A removed account's runs count under the email
kept when it was removed, marked Removed. The four figures, cost per
day and the By account table come from the Usage history and go back to the first day it holds. What the agents did
in those runs is in Insights, which the Usage page links to for the account picked.

**Usage history**:
The tokens, estimated cost, runs and subagents of ended runs, added up per day, account, work,
model, subagent type and outcome as each run ends, with the cost priced then. It is kept on this machine
for as long as Ops Console runs here: deleting Sessions, the daily clean-up and retention never touch it.
_Avoid_: analytics, rollups

**Usage price**:
What the Usage page costs a model's tokens at, per million: the console's list price for its family, a price the
operator set in Prices, or, for a model no family matches, an estimate at the dearest family's price. A model a plan or
the operator's own key pays for is not priced; its tokens are counted only. A price the operator sets costs past usage
again; any other row keeps the cost it was written with.

**Model alias**:
A name the operator gives in Prices so that model ids starting with it are priced as another model, such as a
gateway's name for a known model. Aliases do not chain.

**Run outcome**:
How one run ended, kept 90 days after it ended, also when its Session is deleted: the Session's
title and kind as they were, the account, and for a failed run its failure class and exact error,
the error code, whether a Retry may work, when a usage limit resets, and the tool and subagent of its
last failed step.

**Failure class**:
Why a run or subagent failed, read from its exact error: usage limit, signed out, provider error,
transport error, permission error, tool error, interrupted, or unknown. A failed run's card and tray row, and a
failed subagent's row, show it with the first line of the error.

**Usage read**:
Asking Anthropic, through Claude Code under a Claude account's folder, for the account's current 5-hour and
weekly usage. The console reads every signed-in account on a timer and after a sign-in; Refresh asks on the
operator's click (Refresh all, or one account's Refresh), at most once per account every 30 seconds. Through the Console
relay, the rate-limit headers of each answer from Anthropic update the account's usage too. A failed read stays on the
account with its reason. The same timer and Refresh read Codex accounts (their 5-hour and weekly windows, from Codex's
app-server), Cursor accounts (their monthly plan usage, labelled Monthly) and Antigravity accounts (their 5-hour quota).

**Health check**:
The console's own scheduled check of a Connection, Connector or MCP server, kept as a history, and
the alert when one breaks or recovers. An MCP server a Connector stands for counts under that Connector.

**Sign-in by link**:
Adding a Claude account without a browser tab on this machine: the console shows Anthropic's sign-in
link, anyone opens it in any browser, and the one-time code Anthropic shows comes back to the
console. The other way is signing in in this browser.
_Avoid_: remote login, shared login, callback URL

**Claude account hub**:
What signs the agents in: the Console relay and the console's own sign-ins, or CLIProxy while Use CLIProxy is on. No
setting picks between them. With CLIProxy, every agent's runs send CLIProxy's API key to a CLIProxy server on this machine,
and CLIProxy picks the account and tracks the quota; every agent's accounts, Auto-switch and Smart usage pause, and
DeepSeek, which CLIProxy has no sign-in for, does not run.
_Avoid_: proxy mode, account manager

**Console relay**:
The daemon's loopback endpoint every Claude Code and Codex run reaches for its model, with a key of its own that dies
with the run: Claude Code at its Messages door (Anthropic's API), Codex at its Responses door (OpenAI's Responses API).
It holds every Agent account's sign-in, refreshes it, sends each request on the account the switching rules pick at
that moment, and moves a request a usage limit refused to the next account with room, inside the turn. A run's key is
bound to the Session's agent: its requests go to that agent's provider on the agent's accounts, translated between the
program's API and the provider's, so any account serves either program. It listens from the daemon's start and again on
the same port if its listener closes. Every Claude Code run then works in one Claude Code home, so an
integration signed in once serves every Claude account and stays signed in until the operator disconnects it. When
Anthropic refuses an account through it, or that account's sign-in cannot be read, the relay skips that account for an
hour, or until Try relay again, and the request goes on the next account, as with CLIProxy. Only with every account
refused, or the relay unable to start, do runs work in their accounts' own folders: a fallback, never a choice.
_Avoid_: built-in proxy, gateway

**Claude Code home**:
The one Claude Code folder every run shares through the Console relay: its MCP servers, their sign-ins and the
transcripts. Each Claude account keeps its own folder for its Claude sign-in and usage. The home and every account's
folder hold the same MCP servers, so turning CLIProxy on or off finds each one registered; their sign-ins stay per
folder.

**Auto-switch**:
With Smart usage off, moving the active Claude account once it is used up (its 5-hour usage at the
threshold, no weekly quota left, signed out, or its sign-in refused), carrying each Session's
conversation over. A run cut off by a limit moves on to the next account with room, then the next,
until one takes it. Before an account counts as used up or is picked, a live usage read checks it.

**Smart usage**:
Ranking Claude accounts by weekly quota left per day until the weekly reset, so quota that would go
unused is used first, and moving to the top pick on its own while it is on. It checks accounts live,
moves cut-off runs and makes the second pass as Auto-switch does, and leaves the Held account alone
until that account is used up.

**Threshold**:
The share of an account's 5-hour window (a whole number from 1 to 100%, set on the Accounts page) at which Auto-switch
and Smart usage move away from it while another account is under it.

**Second pass**:
What Auto-switch and Smart usage do once every account is past the threshold: spend each to 100%. A
cut-off run takes the account with the most room left; the active account stays until it is spent,
then the one with the most room follows. Only when every account is spent does a run stop and wait
for Resume at reset.

**Held account**:
The Claude account the operator picked with Use when it was not the Smart pick. Smart usage and
Auto-switch keep it active until it is used up or a run on it hits a limit, then pick as usual. Use of
the Smart pick, or a change to the Smart usage, Auto-switch or threshold setting, ends the hold.
_Avoid_: pinned account, manual mode

**Resume at reset**:
A run that stopped because every Claude account was used up starts again on its own a minute after
the first account resets, as Retry would. A new message, a dismiss or Don't resume drops it; it works
while Auto-switch or Smart usage is on. Not through CLIProxy.
_Avoid_: auto-retry, scheduled resume

**Automatic retry**:
A run cut by a failure that passes on its own (an overloaded or failing API, a broken connection, a Claude Code process
that died, or the silence watchdog) carries on the same conversation after 5 s, 30 s, then 2 min, its cut subagents
named. After three it ends failed.

**Silence watchdog**:
Cuts a turn that heard nothing from Claude Code for 10 minutes while no tool call is open, no background task runs (a
shell, Monitor or subagent the agent started in the background and waits on) and nothing waits on the operator, so
Automatic retry can carry it on.

**Restart carry-on**:
A run the console's restart cut off carries on by itself once the daemon is up, at most 3 times in 5 minutes per
Session, while Auto-switch or Smart usage is on. Its message opens with "Resumed after the console restarted".
_Avoid_: auto-continue

**Access mode**:
What the agent may do in a Session without asking: Full access (the default), Supervised, Auto-accept edits or Auto.
Full access asks nothing, except in plan mode. In the other three, and in Full access while the Interaction mode is
plan, Claude Code's own edit and command prompts reach the operator as Approvals. The console asks nothing on its own
account in any mode: its tools run at once.
_Avoid_: permission mode (Claude Code's own setting, which the Access mode and the Interaction mode pick together)

**Interaction mode**:
How the agent works through a Session's next messages, beside its Access mode: default (work as usual) or plan (read
and propose a plan, change nothing). The Plan switch beside the Access chip sets it, and it applies from the next
message the operator sends; a Trigger, a Verification and a PR Round always run in default. Claude Code and Codex have
plan mode; Cursor and the harness agents do not, and the switch is off with the reason.
_Avoid_: plan permission, planning mode

**Plan card**:
The card a Session draws for the plan the agent proposed in plan mode: its title from the plan's first heading, the
plan folded past 20 lines or 900 characters, and Approve, Edit, Copy and Save. Approve turns plan mode off and sends the
plan, as the card holds it, for the agent to carry out. Save writes it as a Markdown file in the Session's output
folder, named from its title.

**Mention**:
A `$skill`, `@file` or `&repo` in a message. The text the agent reads is `$name`, `@path` or `&name`; the composer and the
conversation draw it as a chip, the skill's name in words, the file's own name with its path in the tip, or the Repo's name.

**Context chip**:
A mention that points the agent at context without changing the Session: a Session as `[@title](session:<id>)`, which
the agent reads on demand; a pull request as `[#12 title](url)`; a Repo's folder as `@path/`; a model as
`@model:<id>`, for the agent to hand work to. `@` lists Sessions, folders, models and files; `#` lists pull requests. A
pasted Session link, or a Session dragged from the Sessions list onto the composer, becomes its chip.

**Cite**:
A passage the operator selected in an agent reply and set in the composer with Cite, as a chip above the box with an
optional comment. It goes with the next message, before the operator's words, as `> ` lines with the comment under
them. The chip goes back to the reply; the stash keeps it with the draft. Add to chat on a terminal's selection makes one
too, naming the terminal and its line numbers, and its lines go in a block under that name.

**Multiple-model send**:
A new Repo Session's first message sent to several models picked with Shift in the model picker. The Session runs the
first; each other model gets a Session and worktree of its own on the same branch.

**Approval**:
The operator's yes or no on one of Claude Code's own edit or command prompts, in an Access mode other than full, or in
any Access mode while the Interaction mode is plan. The console raises none of its own. An Agent question, a Masked
field and a Plan card are not Approvals.

**Agent question**:
What one call of the agent asks the operator, one or more questions (Claude Code's `AskUserQuestion`, Codex's
`requestUserInput`), which its run waits on until the operator answers each one in the Question panel or dismisses it.
Asked in every Access mode. A dismissed one tells the agent no answer came, and it carries on. A typed message does not
answer it: the message queues behind the run.

**Typing guard**:
An Approval that comes in while the operator types in the Session's composer is held, its buttons off, until a pause
of 1.5 seconds, a send or the focus leaving the box, so a key meant for the message cannot answer it.

**Question panel**:
The panel above a Session's message box that shows the open Agent question one question at a time: its options, a field
to type an answer (a Masked field when the question asks for a secret), Back, Next, Send and dismiss. Picks and typed
answers survive a reload of the page; a secret is not kept.

**Integration command**:
A `pup`, `gh`, `glab`, `bkt` or `slashdocs` command the agent asks the console to run through its `run_integration` tool. The daemon runs it at once, as the operator, writes an Action Log row for it and masks stored secrets in its output.

**Clone folder**:
The one folder the operator chooses for clones of repositories on a Git host. It is saved in the `repos` setting, so it stays after a restart or an update, and every clone from the Repos page goes into a new folder of it until the operator picks another. Repos already cloned stay where they are.

**Opened Repo**:
An imported Repo, other than the Session's own, that the operator tagged `&name` in one of the Session's messages. The operator's own runs in that Session write and read its checkout and run `git` there. `open_pull_request` opens a pull request for the Session's own branch only.

**Output file**:
A file the agent wrote in its Session's output folder for the operator: a PDF, a spreadsheet, a chart, an archive. It shows
in the transcript on the turn that wrote it and opens in the console, never launched on this machine. The agent saves a copy, or a
folder of them, in another folder through `save_file`, which runs at once.
_Avoid_: artifact, download

**Attached file**:
A file the operator attaches to a message, or the agent hands a Session it spawns, kept in the Session's own folder under
the hash of its bytes, so the same file attached twice is kept once. An image is served by the type its bytes show, never
its name; a file over 200 MB, or one that would leave the disk nearly full, is refused. A fork gets its own copy.
_Avoid_: upload, asset

**Viewer**:
The popup over the page that opens an attached file, an Output file or a message's code block, rendered by type with a Source
toggle, zoomable by trackpad pinch wherever it has something to enlarge, and never runs the file's script.

**Code block**:
Preformatted text the console draws in a box with a copy icon, however it got there: a fenced block in the agent's text, an
Approval's command, a raw error, a step's output, a request or a text file.

**File change row**:
One line in the transcript for a file the agent wrote or edited: its type, name, verb and added and removed line counts. The
lines themselves show only when the operator opens the row.

### Triggers and skills

**Trigger**:
A place in a tab that starts the agent: Verify and Fix in Monitor, Review PR, Check reply, Address comments, Reply in
thread and Session message on the Sessions and Pull requests pages. Review PR, Check reply and Address comments start a
Round in the pull request's PR Session. Each of the first five runs its own Trigger skill; Reply in thread and Session
message run none. A Trigger has no page and no settings. Whatever the Trigger, the console fetches origin before every
run, and the agent is told to work from the newest production branch.
_Avoid_: action (the Action Log means each command the agent runs)

**Trigger skill**:
The one skill a Trigger's run follows, in one run: `monitor-log-verify`, `monitor-log-fix`, `pr-review`, `pr-reply-check`
or `pr-comments-address`, the console's own, never a Custom Skill. It holds the steps of the work in order; the console
keeps the brief, the closing turn or submit tool, and every push or post. The console records no step, and a failed job
starts over. Discover lists the five with the Ops Console pack's skills, each tagged with the button that runs it; they
belong to no pack and stay when it is uninstalled.
_Avoid_: Playbook (retired)

**Playbook**:
Retired. Each Playbook the operator made became a Custom Skill, and each agent button runs a Trigger skill instead.

**Job**:
A Trigger's run that follows its Trigger skill and then the console's closing turn: a Verification or a Fix. Review PR,
Check reply and Address comments start a Round in a PR Session instead; Reply in thread and Session message are chats.

**Skill**:
A named instruction document the console keeps: a name, a description of when to use it, and Markdown instructions. It
is a Built-in skill or a Custom Skill. A Trigger's run loads only its Trigger skill; a Session message may load any. The
agent sees each skill's name and description and loads the instructions when the work needs them. Text only, no scripts
or files. Not the skills in `.agents/skills/`, which are for this repo's developers, and not a Project skill or a
Default skill.
_Avoid_: plugin, add-on, prompt

**Built-in skill**:
A Skill the console ships in a Skill pack. The operator installs the pack; the skill is read-only and the console updates
its text. Its badge in the console names its pack.

**Skill pack**:
A set of Built-in skills installed and uninstalled together. The Skills page lists packs under Discover, where an installed pack's skills are read; Yours holds only Custom Skills. Two ship today: Ops Console, the console's own skills for a change from spec to pull request (`spec`, `grilling`, `ship`, `code-review`, `commit-message`, `pr`, `humanizer`, `refactor`, `retro`), and Caveman, coding methods in a terse voice. A run asked for one skill of a pack also gets the rest of that pack, so its skills can call one another.

**Custom Skill**:
A Skill the operator wrote. It is available to every Session; no Trigger runs one.

**Project skill**:
A skill in a Repo's own folder, with a `SKILL.md` that names and describes it. A Session in that Repo may call it from the `$` menu. The console
reads it and never keeps it, and it is not a Trigger skill.

**Agent skill**:
A skill the Session's agent program finds by itself, outside the console's lists: Claude Code's from its account
folder, plugins, claude.ai sync and the Repo; Codex's from its own list; Cursor's from its skill folders. The `$` menu
lists it under the program's name. The console reads it for five minutes and never keeps it. Not a Project skill, which
the console reads from the Repo's folder itself.

**Default skill**:
A skill the console gives every run except a pull request action's, for documents (`docs`) and diagrams (`diagrams`). Text
only, with no install: the Skills page and the `$` menu do not list it, and a Trigger can neither add nor drop it. A
skill the Repo or folder provides for the same output comes first.

**Bundled skill**:
A skill Claude Code itself ships, such as `verify`, `run`, `code-review`, `ship` and `steward`. Not a Built-in skill, which
the console ships in a Skill pack.

**Skill message**:
A Session message that starts with `$` (or `/`) and a skill's name, followed by a free note that is the task. It runs that
skill for that message only, with the other skills still available.

**Scratch copy**:
A throwaway copy of a Repo's code for a Verification, at the newest commit of the Repo's default branch on origin (the
local branch when origin cannot be reached), where the agent may write files and run local commands. The steps of
`monitor-log-verify` that write carry the tag "may write".

### Monitor

**Service**:
A deployed app the console watches in a log source, one per source, service name and env. Its
code is a local Repo, or a Git URL on its Git host when there is no local copy. Failing logs that name no service are
the Service `(no service)` of their env.
_Avoid_: app, microservice

**Check interval**:
How often the schedule scans a Service and how far back that Scan reads: 6, 12 or 24 hours, in slots from the
daily scan time of the Service's log source Connector.

**Route**:
One HTTP method and path of a Service (`POST /fb/webhook`), the unit a Scan reports on.
_Avoid_: endpoint, API

**Scan**:
A read of the failing requests in a log source, Datadog, a Log folder, CloudWatch logs, Loki or New Relic (logs with an HTTP status code of
400 or more, or an error level, or the codes the operator picked) over a time window in every env, whatever Service the log names or
whether it names one, on the schedule or when the operator asks. Each connected source is read on its own schedule. A Scan of one Service reads
its own env. Logs with no `env` tag count as the env `no env`. It groups the logs into Alerts and marks Routes healthy,
failing or rapid.
_Avoid_: check, sweep

**Fingerprint**:
The identity of an Alert: Service, Route (none for a log with no request), HTTP status code and the error signature with
ids, numbers, timestamps and addresses masked. For a Log folder, CloudWatch logs, Loki or New Relic the log source is part of it too. Two failures with the
same Fingerprint belong to one Alert.

**Severity**:
An Alert's tier. High: one 10-minute bucket reaches the rapid threshold. Medium: errors per hour reach the failing
threshold, and the logs are at error level or the status code is 500 or more. Low: anything else.
_Avoid_: priority, sev2

**Regression**:
A resolved or dismissed Alert that fails again after a healthy Scan. It reopens the same Alert.

**Freshness**:
How long since the last finished Scan that covered an Alert's Service and status code. It warns past two Check
intervals.
_Avoid_: staleness, age

**Recheck**:
One read of the Alert's log source for its query over the last hour, made when a Verification or a Fix starts, with no
model turn. It says whether the failure is still happening.

**Log source**:
Where a Scan reads failing requests from: Datadog, a Log folder, CloudWatch logs, Loki or New Relic. Loki means a Loki read through Grafana Cloud's hosted server or at its own address. Each is a Connector, and a Service, an Alert and a
Scan belong to one source. Monitor shows a tab per connected source after All sources, each with that source's open Alerts by tier.
_Avoid_: log provider, backend

**Loki data source**:
One Loki in a Grafana stack that the Loki logs Connector reads. The operator picks it when the stack has several.

**Daemon sign-in**:
A sign-in the console performs itself, with its own client, and keeps in the Keychain. Grafana Cloud, the Google Connectors and every hosted MCP Server that lets the console register use one, so every Claude account and CLIProxy share it. Every other MCP sign-in belongs to Claude Code: it is kept once in the Claude Code home through the Console relay, and per Claude account only in the own-folder fallback.
_Avoid_: console sign-in

**Hosted bridge**:
The stdio MCP Server the console registers in the Claude Code home and every Claude account in place of a hosted server it holds the Daemon sign-in for. It relays the server's tools, resources and prompts, and asks the daemon for each access token, so it holds no refresh token and the daemon is the only one that refreshes.

**Signed-in check**:
A read-only check that the sign-in the agent uses still works: an authenticated initialize and tool list with the token
runs would use, the console's own or the one Claude Code keeps. It reads signed in once the server listed its tools for
that token, and names who through an identity tool the server marks read-only; needs sign-in on a 401 or an auth error,
with the reason; reachable, sign-in not checked only when no token can be read. It names the Claude account it ran for,
or every account for a sign-in they share.

**Log folder**:
The folder the OpenTelemetry logs Connector reads: OTLP JSON log files a Collector's `file` exporter writes on this machine.
The console reads it and never writes in it. The agent has no tool for it and works from the Samples in its brief.
_Avoid_: log directory, log drop

**Setup**:
One of the two saved configurations, Local or Prod, of the Loki logs and OpenTelemetry logs Connectors. One is active and the
Monitor reads that one; the other is parked, and switching swaps them and deletes no Service, Alert or secret.
_Avoid_: profile, environment

**Log group**:
A CloudWatch Logs group the CloudWatch logs Connector reads. The operator picks it, and it is one Service.

**Prod parity**:
The section of a Report or pull request description that says how the run differed from prod: code version, data,
configuration and environment, dependencies.

**Sample**:
One log event kept on an Alert, with secret values and request body values redacted.

**Alert**:
One kind of failure in a Service's logs, raised by a Scan. It moves from open through verifying, verified, fixing and
PR open to resolved, or is dismissed. An open Alert no Scan has seen for 14 days is resolved by the console.
_Avoid_: incident, issue

**Suspicious**:
A badge on an Alert whose route path or log line matches a known attack-probe pattern: path traversal, a probe path such
as `/wp-login.php` or `/.env`, or an injection fragment. It labels the Alert and changes nothing else: the Alert is read,
ranked and fingerprinted as any other.
_Avoid_: malicious, attack

**Verification**:
The agent's attempt to explain an Alert from the code, in a scratch copy of it: follow the log through the code end to
end, replay the request and test with mock data locally when it can, cross-check Connections, and write a Report on the
issue and its fix.
_Avoid_: investigation, triage

**Report**:
The written outcome of a Verification: steps, the replayed request and its result, root cause and
proposed fix.

**Review**:
The operator's decision on a Report: confirm as a bug or improvement, or dismiss. A dismissal can be undone.
_Avoid_: approval

**Ticket**:
Retired. A Fix makes no Jira issue. A ticket an earlier Fix made stays in its Alert's history as the Ticket created event.

**Fix**:
The work that follows a confirmed Review, in the Alert's Session, in three stages: Branch (`fix/<slug>`, from the newest
commit of the Repo's default branch on origin), Skill (one run of `monitor-log-fix`: code change, mocked tests, the full
suite and a diff review) and PR (the agent's commit and PR description, then the console's push and PR opening). A Fix
branch with no commit beyond its base opens no PR, and the Fix fails with the agent's reason. A merged PR resolves the
Alert; a PR closed unmerged, or the operator's Cancel, abandons the Fix.

### Sessions and pull requests

**Repo**:
A local git repository imported into the console, identified by its top folder, where Sessions run. Its Git host and
`owner/name` follow the folder's `origin` when that changes, and follow the Git host when the host reports the
repository under a new owner and the folder's `origin` has not changed. The console never edits `origin`.

**Git host**:
The service holding a Repo's remote: GitHub, GitLab, Bitbucket, Azure DevOps, or Forgejo (Gitea and Codeberg too). A
Repo on a self-hosted server, such as GitHub Enterprise or a company GitLab, reads as that host once the operator adds a
Git host account for the server.

**Git host account**:
One sign-in on one Git host server that pull requests are read and written with: a token the operator pasted, checked
with the server and kept in the Keychain, or the host CLI's own browser sign-in (`gh`, `glab`, `az`). Added in
Settings › Git hosts; a host may have several. Each Repo picks one, or none for the host CLI's default sign-in. Removing
one puts its Repos back on that default.
_Avoid_: forge account, host token

**Saved view**:
A named set of the Pull requests list's filters, Whose and grouping included, kept by the console. Picking it puts the
whole set back.

**Issue tracker**:
Where a Repo's issues live: the Git host's own issues, or Azure Boards, Forgejo, Jira, Linear or Shortcut. The console
works it out from the folder's `origin`, or the operator sets its address on the Repo. The Issues page reads and writes
it as the operator; Bitbucket's issues and any other tracker open on the web.
_Avoid_: ticket system, board

**Tracker account**:
A tracker host, organization or workspace the console keeps a token for, set in Settings › Issue trackers. The token is
in the Keychain; GitHub and GitLab need none, since `gh` and `glab` sign in for them.

**Linked issue**:
An issue tied to a Session, because the Session started from it or the operator linked it in the Session panel. A pull
request drafted for the Session ends with a closing line for each.

**Pull request opening**:
The console's push of a Session's branch from its Session worktree to `origin` and its call to the Git host to open the pull request, run in the daemon as the operator. The Session keeps it in its Session pull requests. The agent writes the title and description and asks for the rest. The operator's click starts it in a Session, as does the agent's `open_pull_request` call, which runs at once, and a confirmed Fix starts it by itself. A branch that moved on `origin` is rebased onto it first, never forced.

**Text generator**:
A model API the console calls to write a Session's title, a branch name, a commit message or a pull request's title and
description, with no agent run: OpenAI, Anthropic, OpenRouter, or an OpenAI-compatible server such as Ollama or LM
Studio. The operator adds it with an API key, kept in the Keychain, and chooses one in Settings › Text generation. With
Default chosen, or when the chosen one is off or fails, the console writes that text as it always has.
_Avoid_: text model, writer model

**Review guide**:
A pull request's tour in reading order, on its Review guide tab: numbered stops, each with what it changes, the files it
owns, at most one call for the maintainer to make (a trade-off, contract, product call, risk or accessibility) and up to
two questions about intent. The text generator that writes pull requests writes it from the diff, its commits and the
threads review resolved; every changed file sits in one stop. The newest is kept until the daemon stops and reads as
written for an older head once the branch moves.

**Clean up transcript**:
A composer command that tidies dictated text with the text generator that writes Session titles: punctuation,
fillers and spoken corrections, nothing reworded. It takes the selection in the box, with the draft around it as context,
or the whole draft when nothing is selected. Transcript cleanup instructions in Settings › Text generation replace the
built-in rules.

**Writing style**:
How a text generator words commit messages and pull requests: Repository conventions (the Repo's recent commit
subjects, pull request titles and `AGENTS.md`), Conventional commits, or Custom instructions.

**Session title instructions**:
The operator's own rules for the Session titles a text generator writes, such as a language or a length. Set for every
Repo, or as one Repo's own; they win over the built-in title rules.

**Repo text generation settings**:
A Repo's own override of the text generator, the Source control generator, the Writing style and the instructions. A
field left on Inherit follows the console's; Reset all puts every field back.
_Avoid_: project override

**Regenerate title**:
Writing a Session's title again with its text generator, from the whole conversation and the current title.

**Prompt suggestion**:
The next message the text generator for titles predicts after a turn the operator started, offered as a chip above
the empty composer. A click or Tab puts it in the box; Escape dismisses it. Set in Settings › Text generation; Default
writes none.
_Avoid_: autocomplete, next prompt

**Session pull requests**:
The pull requests the console opened for a Session, kept as a list that the Session panel shows. It does not hold a pull request that only the conversation names, or one someone else opened.

**Merge checks**:
The five things the pull request page lists between a pull request and its merge: approval, checks, conflicts, open
threads and the Agent Review. Merge stays disabled until a reviewer approved, and while the branch conflicts with its base.

**Conflict check**:
The console's background test of whether a pull request's branch merges into its base as both stand on `origin`: it
fetches both into the Repo's folder and runs `git merge-tree`, which touches no branch and no work tree. The answer is kept
two minutes per head commit. When git cannot fetch, the check reads "Conflicts not known" and does not disable Merge.

**Outdated**:
A pull request comment whose line a later commit moved or removed. The Git host's own flag decides when it gives one; otherwise a comment whose line is not in the newest diff is outdated. A thread card and the Comments menu on Files changed show it.

**Sessions inbox**:
The Sessions page's list of Sessions, in the sections Pinned, Active, Working and Settled, with Session groups
under their headings, the Repo as a chip, a filter and a + New that picks a Repo (or none) and a branch. A row shows the
Session's pull requests, and hovering it opens a card with them.

**Session group**:
Sessions with a shared goal kept together in the inbox under one heading, across Repos (t3code's thread groups). A
Session is in at most one. A Session another one starts joins its group; the last one out removes the group.
_Avoid_: folder, project, thread group

**Drag to settle**:
Pressing a row's Settle or Reopen button and dragging down or up to act on the run of rows it passes.

**Draft**:
Text in a Session's composer that was not sent, with the files and picked elements attached to it. The console keeps it
per Session, across a reload, and the Sessions inbox marks the row of a Session other than the open one with a Draft
badge until the text is sent or cleared. A file stays in it until its × removes it or the message is sent. An Edit draft
is not a Draft.

**Edit draft**:
The edit of a Session's last prompt, in the composer's own message box drawn in place of the prompt: its text, files,
skill and picked elements. The console keeps it per Session and message, across a page switch and a reload, until
Cancel or Revert and rerun. It marks no row.

**Delete prompt**:
The action on a Session's last prompt while no run is going: the prompt and the agent's reply after it leave the
conversation, and the next message goes on from the conversation before it. With Revert files too, ticked when the Turn
checkpoint before the prompt can restore, the files go back from it. No run starts.

**Turn checkpoint**:
The Session's folder after one turn, saved by the console as a commit in a hidden ref,
`refs/ops-console/checkpoints/<session>/<n>`. Checkpoint 0 is the folder before the first turn. Each keeps the files its
turn changed itself, leaving out what a pull, merge or rebase in the turn brought in. Each Opened Repo gets one too, at
the same number, in a hidden ref of its own repository; a Repo opened later starts from the turn before its first.
_Avoid_: snapshot

**Edit from here**:
Rewinding a Session's conversation to just before any sent prompt, which goes back into the composer to edit. Revert and
keep changes leaves the files. Revert files too puts them back from the Turn checkpoint before the prompt, the operator's
own edits since included; it is offered only where that checkpoint exists and no other Session works in the folder. Each
Opened Repo goes back too from its own checkpoint at that turn, unless it has none or another Session works in it; the
note names the ones left.
_Avoid_: undo

**Review comment**:
A comment on lines picked in the Diff panel, or the lines alone (Quote), waiting as a chip in the composer. Comments on
any number of files and Diff sources go with the next message, each as a `<review_comment>` block after the operator's
words.

**Queued message**:
A message the operator queued while the Session's run was going. The queue holds any number, in order, on the
composer's top edge; over three it folds to two and "Show all N queued". The oldest goes out when a run ends done. After
a Stop, a pause, a failure or a restart that did not carry on, the whole queue is On hold until Resume, Enter in the
empty box, or a new message. Each has Send now (steered into the running turn, or started when none goes), Edit (in the
composer, with the Session's draft kept aside) and Remove (at once, never sent).

**Steer**:
A message the operator sends into the turn the agent is running, which reads it at its next step. Claude Code and Codex
take it in the turn, and Cursor's run restarts with it. A command, an Approval waiting, or a turn that is ending sends
it to the queue instead, with a note under the box saying why.

**Follow-up behaviour**:
What Enter does while the agent works: Steer (the default) or Queue. `mod+Enter` does the other. Set in Settings › Chat
and kept per browser.

**Keybinding**:
A rule that runs a command on a key press: a `key` such as `mod+shift+k`, a `command` such as `session.stop`, and an
optional `when` clause over conditions such as `composerFocus` or `terminalFocus`. The console's defaults hold until
the operator's `keybindings.json` in the data folder gives a command rules of its own; the last rule that matches wins.
Settings › Keybindings lists every command.

**Prompt stash**:
Prompts the operator set aside with `mod+s`, with their files, picked elements and Cites, up to 100 per browser and never
deleted on their own. `mod+s` in an empty box restores the only one, or opens the stash menu. An entry with files
restores only in the Session whose folder holds them.

**Prompt recall**:
ArrowUp in an empty composer brings back the Session's earlier prompts, newest first; ArrowDown goes forward, and past
the newest empties the box. Words, skills and mentions come back; files do not.

**Rich text composer**:
The Session composer styling Markdown as it is typed, set in Settings › Chat and on by default. In a code block Enter
adds a line and a language picker names the block's language; Shift+Enter continues a list or quote, Tab nests list
items, and mod+B, mod+I, mod+E and mod+Shift+X wrap the selection. The message is the text as typed. Undo in the
composer steps back a word, a paste or a chip at a time.

**Send shortcut**:
Which key sends from the composer, per browser: Enter, mod+Enter once the message has a line break, or mod+Enter
always. Its hints and placeholders name the key.

**Type-to-focus**:
A character typed, or a paste made, with the focus on nothing that takes text goes into the Session's composer. Keys a
Keybinding claims, and keys in a terminal, panel, list, menu or dialog, stay where they are.

**Visit marker**:
The "New since your last visit" divider above the first agent message that came or finished after the newest one the
operator saw in this browser. Picked once per visit; a first visit has none.

**Side chat**:
A Session that asks a quick question beside another, with its conversation, folder, model and Access mode, while that
Session keeps working. `/side` or `/btw` starts one, as do New side chat and Ask in side chat. It opens as a tab of the
right panel, is listed under the Session's Side chats and nowhere in the inbox, and is deleted or archived with the
Session. Add to chat, or an `@` mention of its title, brings it into the Session's next message.
_Avoid_: thread, sub-session

**Goal**:
What the agent works toward across turns until it holds, set with `/goal <criteria>`. Claude Code keeps it itself and
the console follows its replies; Codex keeps it through its app-server, which can also pause and resume it. The goal row
above the composer shows it with Resume and Clear.

**Clear**:
`/clear`: the Session's next message starts a fresh agent session. The conversation before it stays on the page above a
New session line, and the goal goes.

**Restart agent session**:
The Session's next message starts a new agent process, which reads skills, plugins and MCP servers again; the
conversation goes on.

**Context from**:
The link from a side chat to the Session it asks beside.

**Recent-Session switcher**:
The list of Sessions the operator visited, newest first, shown while the modifier of `session.recent.next` or
`.previous` is held. Tab moves, letting go opens the picked one, Escape cancels.

**Session**:
One conversation between the operator and the agent, named for its first task. It runs in one Repo on one branch, in a
Session worktree, except a
dev-tools Session and an anonymous Session, which have no Repo. A pull request has its own Session for the agent's
replies in threads, with no composer, one PR Session for the operator's presses of its three buttons,
and an Alert has one for its Verification and Fix. The agent may start Spawned Sessions from one.
_Avoid_: chat, thread

**Browser panel**:
The panel beside a Session's conversation that shows pages from the Session's Chrome, one tab each. The operator and the
agent drive the same tabs. It blocks no request the page makes; the panel lists the outside hosts the page called. The agent
opens only loopback pages in it.

**Cookie profile**:
The cookie jar a Session's Chrome uses: the Session's own, Incognito (nothing kept after its Chrome closes) or a named
profile that every Session picking it shares, so a sign-in made in one holds in the others. Picked from the Browser
panel's person button; named ones are managed in Settings › Browser.

**Mini player**:
The tab the agent drives, drawn in the corner of the conversation while the Browser panel is closed, until a moment
after the agent lets go. It opens the panel or floats the tab in a picture-in-picture window.

**Preview tunnel**:
The way a Paired device's Desktop app opens a loopback page of the console's machine in the device's own browser: each
connection is carried to the port as raw bytes, so the page keeps its origin and hot reload.

**Browser window**:
One tab of the Browser panel in a popup window of the operator's own browser, with the toolbar and the page. The panel
shows a placeholder for that tab until the window closes.

**Session window**:
One Session in a window of its own, with no sidebar, opened by Open in a window in the Session's header: a popup in a
browser, an app window in the Desktop app. The Sessions page shows a stand-in for that Session until the window closes.
A link in it to another page opens in the window that opened it.
_Avoid_: pop-out, detached Session

**Inspector**:
One tab's Chrome DevTools, docked in the Browser panel (under the page or beside it) or in a popup window of the operator's
own browser, opened by Inspect. It reads and edits the tab's page through the daemon, which passes DevTools' own requests
and refuses the rest.

**Found database**:
A database on this machine, in a Docker container or installed on the machine itself, that is not a Connection yet. No page lists
them, and Integrations counts the ones in Docker. The agent finds them with `find_local_databases` and saves each one
without asking, once its check passes; it asks only for a login it cannot find.

**Local tool**:
A command line tool the machine already has set up and signed in, such as Docker, `kubectl`, Helm or Terraform. The console finds
it, lists it under On this machine in Integrations and names it in a Session's prompt. A command of it runs as any other
command does. It is not a Connector: there is nothing to sign in to.
_Avoid_: integration, plugin

**Leftover**:
A folder in the data folder that was kept for a Session, such as its attached files, and belongs to none now. Privacy counts them and clears them by name; a worktree is never cleared as one.
_Avoid_: orphan, garbage

**Connector program**:
A program a Connector runs or installs with, such as `pup`, `gh`, `bkt` or `npx`, or that the console runs itself, as Tailscale for Remote access. The console finds it on the login PATH and lists it under On this machine beside the Local tools, with the Connectors that use it. A run is not told about it: a `gh` or `pup` command runs in the run's shell or as an Integration command. The console installs the ones it has a route for on this OS (Homebrew, winget, `apt-get` or `dnf` with Administrator access, or the program's own release); for the rest the tile says where to get it.
_Avoid_: dependency, local tool

**Local server**:
A Session's process listening on a loopback port, with its port, name and folder: one a Session process started, or one
running in the Session's folders; Windows gives no folder, so there the Session's process tree decides. Other listeners
on the machine are not shown.

**Session process**:
A command the daemon runs for a Session as the operator, in the Session worktree: a dev server, a
database, a test watch, a shell. The operator starts it, or the agent does with `start_process`. It runs until stopped,
the Session is deleted or the daemon exits, and shows in the Terminals dock.

**Project file**:
A Repo's checked-in `ops-console.json`, t3code's `t3.json` under the console's name: the Repo's Actions, how a Session
worktree is checked out (sparse patterns, submodules, a Worktree layout), its icon, and repositories an import of its
folder leaves out. The console reads it each time it needs it; an invalid one is ignored whole. PR Sessions never run it.
_Avoid_: t3.json, project config

**Action**:
A named command of a Repo, from its Project file or kept for it in the console, that runs as a Session process in the
Session's worktree: from the Session panel, the Terminals dock's script menu or its `script.<id>.run` keybinding.
_Avoid_: project script, task

**Setup script**:
The first Action marked `runOnWorktreeCreate`: it starts when the console makes a Session worktree. With `async: false`
the Session's first run waits for it.

**Settle script**:
The first Action marked `runOnSettle`: it runs in the worktree each time the Session settles, after the Actions marked
`stopOnSettle` stop. One at a time across the console.

**Worktree layout**:
A Project file's own `create` and `remove` commands that make and take away a Session worktree in place of the console.
Each runs only once the operator approved its exact text on this machine.

**Terminals dock**:
The panel under a Session's conversation and Browser panel for its Session processes, laid out as an editor's terminal
panel. One bar of icons holds the selected process's name and state, New terminal (with a menu of scripts and folders), Split
right and Split down, Restart, Delete (a running process is stopped first), the move into the Right panel, Maximize and
Hide; below it sit the output and, from the second process on, a process list at the right. A right click on a terminal
offers Add to chat, Copy, Paste, Select all, Find, Clear and Jump to latest, and Cmd-click opens an address in the
Browser panel or a file position in the editor. Its splits and the process in focus are kept per Session. Hiding the dock
ends nothing.

**Fork from this response**:
The icon under a finished agent response that opens a new Session holding the conversation up to the end of that response. The new Session has the same kind, Repo, branch, model, effort and Access mode and a working folder of its own, so code the source left uncommitted is not carried over. The source goes on as it was. Only `repo` and `anonymous` Sessions fork.

**Split**:
A button of the Terminals dock that opens a new shell beside the selected process (Split right) or under it (Split down),
so the two show together.

**Right panel**:
The strip of tabs beside a Session's conversation: the Session panel, the Diff panel, the Browser panel, the Files tab,
the Terminals, one tab per Side chat and one per File tab. The tabs, the one on show and the newest 20 closed ones, which
Reopen closed view brings back, are a Remembered view kept per Session. Under a 980px window it slides over the
conversation.
_Avoid_: sidebar, drawer

**Files tab**:
The Right panel tab that lists the Session folder's files, narrowed by typing a name. A click opens one in a File tab.

**File tab**:
One file of the Session's folder or an Opened Repo in the Right panel, its lines numbered and highlighted. The operator
edits and saves it there; a save that finds the file changed on disk since asks to Overwrite or Reload. Preview opens it
in the Viewer. Cmd or Ctrl-click on a `path:line` link in a reply opens one at that line.
_Avoid_: editor, file viewer

**Element pick**:
The operator's click on an element of a tab's page in pick mode (the toolbar's pointer-arrow button). The element, with a
crop of it, becomes a chip in the Session's message box, and the message then carries its selector, text, markup and styles
in a delimited block. A typed value, a password field, cookies and storage are never taken. The agent cannot pick.
_Avoid_: annotation, selection

**Spawned Session**:
A Session the agent started in an imported Repo through `spawn_sessions`, with a task the agent wrote. One call starts
one for each Repo on its list, at once. It is a `repo` Session in every other way: its own worktree, branch and pull request, in
the starting Session's model, effort and Access mode, with a Spawn role. It cannot start others. Its header names the
Session that started it. The starting Session's agent can read its state, wait for it, stop it and answer its Agent
questions, except one asking for a secret.
_Avoid_: child chat, subtask

**Spawn role**:
The kind of work a Spawned Session is given, which shapes what it hands back: Implementation changes code and opens a
pull request; Research, Review and Test change nothing and report.

**Spawned Session result**:
A Spawned Session's last reply when its run ended, masked and cut. It reaches the starting Session's agent once: from a
wait, a status read, or else as a message from the Spawned Session.
_Avoid_: report, output

**Session-to-Session message**:
A message one Session's agent sends another with `send_to_session`, shown as From Session with a link to the sender. It
cannot reach a Session whose Access mode allows more than the sender's.
_Avoid_: thread message

**Todo list**:
The agent's own list of steps and their status, from Claude Code's TodoWrite or Codex's plan. The latest stays above the
composer.
_Avoid_: plan, tasks

**Imported conversation**:
A Claude Code or Codex conversation brought from the CLI's own store into a Session of its folder's Repo, by Welcome or
Import history, that resumes where it left off. One conversation maps to one Session; the CLI's files are not changed.
_Avoid_: history sync

**Subagent**:
An agent the main agent starts inside a run with the Agent tool, for one independent part of the work or for work that prints a lot. The console registers `explorer`, `test-runner` and `reviewer` in every run. The main agent waits for all of them and gives the operator one merged answer. A Session keeps the subagents of its latest run, and the row under the agent's turn, the waiting row and the Session panel show them. One still working when its run ends unfinished is interrupted: Play, Retry and the resume after a limit tell the agent to resume it by its id, so it carries on from its own transcript; one follow-up names any the agent left unresumed, and Resume in the tray does it for one. Not a Spawned Session, which is a Session of its own.
_Avoid_: child agent, worker

**Session panel**:
The right-hand panel that gathers a Session's surfaces (Browser and Terminals), its branch, pull requests and Changes,
which opens the Session diff, its servers, opened Repos and Output files, and its lineage: the Session that started it,
the Sessions it started and its subagents.

**Batch card**:
What the starting Session's transcript shows for a `spawn_sessions` call: each Spawned Session with its Spawn role, state,
branch, pull request and result, whether the starting agent has read it, a button that opens it, and Stop per run and
for all.

**Running tray**:
The sidebar popup of agent runs, filtered and grouped: the ones that need the operator, the ones going with the
subagents they started, and the ones that ended unfinished (stopped, paused, out of usage, signed out, interrupted by a
restart). An unfinished run stays until the operator dismisses it. Each entry shows how long the run took and controls
to pause, stop, play or retry it, a Resume on each interrupted subagent, and for a run waiting on Resume at reset when it
starts, with Resume now and Don't resume. It opens in place to its facts.
_Avoid_: notification panel, running tasks

**Settings**:
The page at the foot of the sidebar, under the Activity and account cards. Its list column, the same as on Sessions and
Pull requests, holds its tabs as t3code groups them: first, with no heading, General, Appearance, Chat, Diffs & pull
requests, Keybindings and Notifications; then Agents (Accounts, Text generation, Sessions), Code (Worktrees), Access
(Remote access) and More (Storage & privacy, Diagnostics, Archive, About). `/settings` opens General. In the collapsed
sidebar, hovering it opens a menu of every tab. An old address goes to its new home: Usage to the Usage page, Runs,
Insights and Failures to the Activity page, Privacy to Storage & privacy, and a section General held to the tab that
holds it now.
_Avoid_: preferences, admin

**Settings search**:
The box in the Settings header, opened with mod+F or `/`, that finds a single setting by its name, section, tab or a
word about it, and scrolls to its row, opening a folded part on the way.

**Restore defaults**:
Putting every changed setting on a Settings tab, or on all of Settings, back to its default after a dialog that lists
them. A row's own Reset puts back one. A Repo's own settings stay.

**Repo override**:
A Repo's own value of one of the daemon settings a Repo can set: its default model, effort and Access mode, its text
generation choices, its auto-settle rules, Carry on runs after a restart, and its worktree cleanup and submodules. It
wins over the console's value for the Repo's Sessions. Settings shows a Repo's values when it is picked in Settings
for; each row there is Overridden or Inherited, and Reset makes it inherit again.
_Avoid_: project setting, scoped setting

**Sidebar**:
The left bar: New Session and Search at the top, then Work (Sessions, Pull requests, Monitor) and Set up (Repos,
Integrations, Skills); at its foot the Activity card, which opens the Activity page, the account card, which opens the
Usage page, Settings, and the theme and collapse buttons. Each card's arrow opens its popover beside the sidebar: the
Running tray, or the agent accounts. Search (`mod+K`) opens the Sessions list with the cursor in its search field. Collapsed (the button or `[`), it shows icons only: a short
rule between the groups, a count on the corner of an icon, and each name beside its icon on hover or focus.

**Activity page**:
The page the sidebar's Activity card opens, at `/activity`, with the tabs Runs, Failed runs and Insights. Runs is every
agent run: whether to look at it (its health), what it does, where its time went, and why it is slow or ended. The three
tabs have the controls of the Running tray, plus the Queued message and whether Desktop alerts are on. The summary of
the runs going shrinks to one line when nothing runs. A Failed part, a failure count or See all opens Failed runs.
_Avoid_: Agent runs page, dashboard, monitor

**Usage page**:
The page the sidebar's account card opens, at `/usage` (as t3code's), and `mod+U`: the Account usage of each Agent
account for a range, by day and account, narrowed to one account or agent. It links to Insights for the account picked.
_Avoid_: Settings › Usage, dashboard

**Insights**:
The Activity page's view of what the agents did in the runs that ended in a range, narrowed by any Insights filters:
how many runs, how they ended, how long they took and what they cost, each against the range of equal length before it
and drawn day by day; who did the work, the Subagent scorecard, where tool calls fail, by work, cost per run, the latest
failures, Repos, models, and the top spenders with their agents. Counts, tokens and cost come from the Usage history
when nothing but an account is filtered, otherwise from the run detail, kept 90 days. Run time, Repo and tool always
come from the run detail.

**Insights filter**:
One value of one dimension (day, account, work, Repo, model, subagent type, tool, or a tool in one agent) that narrows
every panel of Insights to the runs that match it. Clicking a mark sets it and clicking it again clears it; it shows as a
chip and stays in the address. A panel ignores its own dimension's filter, so it still shows what was picked against
the rest.

**Subagent scorecard**:
Insights' list of each subagent type, worst failure rate first: agents, failure rate and its trend by day, average
time, cost per agent and cost. A type that fails a quarter of the time or more is marked as failing often.

**Failures table**:
The Activity page's Failed runs tab: its view of every failed run and failed subagent from the last 90 days, newest first. Each row links to
the Session that failed, or reads "Deleted Session" once it is gone, and shows its Failure class and exact error.

**Run health**:
What the Activity page says about a run: on track, slow, needs you, failed or stopped. The daemon reads it from the
run's steps, its Approvals and its outcome.

**Alert Session**:
The Session an Alert's first Verification makes, linked to the Alert. Every later Verification and Fix stage runs in
it: a Session in the Service's Repo, on the Repo's default branch, or an Anonymous Session holding a clone.

**Session worktree**:
The git worktree a Session in a Repo works in, under the data folder, made from the newest commit of the Repo's default
branch fetched from origin. Sessions on different branches work at once, and the operator's own folder is never checked
out. A Session on the default branch, or on a branch the operator's own folder holds, starts on a detached HEAD and keeps
the branch's name. The console fetches the default branch before each run and pushes the branch for a Pull request
opening. Storage cleanup may remove it while the Session stays; the next run, process, Commit or Push makes it again.
_Avoid_: checkout, working copy

**Session diff**:
What a Session's folder changes, shown in the Diff panel beside the conversation from one Diff source.
_Avoid_: Changes panel

**Diff source**:
Where the Diff panel's changes come from. Changes: the branch against its base (the default branch on origin unless the
operator picks another), committed or not. Uncommitted: the working tree against HEAD. A Turn: its Turn checkpoint
against the one before; Latest turn is the newest; a Turn range shows an earlier turn up to it together. A Commit: one
of the branch's newest 100 against its parent. Every source reads the Session's folder or one of its Opened Repos.

**Anonymous Session**:
A Session with no imported Repo. It works in a folder of its own in the data directory, and the agent may clone a
repository into it. When the operator names an imported Repo, the agent joins it with `join_repo`, and the Session
becomes a Session in that Repo. A Verification or Fix for a Service with no local Repo runs in one that holds a clone of
the Service's Git URL.

**Setup tools**:
The console tools a Session message gets in any Session but a PR Session to set things up: save, edit, check, list and delete
Connections (a save of a database that is a Connection already changes that one), find the Found databases, add and sign in remote MCP Servers and Connectors, read files, folders, pages
and other apps' Keychain items with secrets swapped for Secret placeholders, and ask for a secret in a Masked field.
Each runs at once, with no Approval. A save, or an edit of the config or secret, checks the credentials with one real
read first and changes nothing when it fails, unless the agent turns `check` off or the type has no server to check
with. Jobs, PR Sessions and Reply in thread do not get them.
_Avoid_: anonymous tools

**Masking**:
The one rule the console holds over a run: a password or credential the console stores in the Keychain is never shown in
plain text. Wherever it would reach the operator (a page, the transcript, tool output, the Action Log, the Terminals
dock's output, a log, or text the console posts to a Git host) it reads `[redacted]`. A field that holds one of the
console's own fixed words keeps it: a Connection's type, Access Level and status, and a Connector's id. Masking never
blocks a call.
Screenshots and page content in the Browser panel, binary files, and data at rest (Claude Code's transcripts,
`state.db`) are not masked.
_Avoid_: redaction (a Sample's values are redacted by pattern), censoring

**Masked field**:
The password input a Session shows when its agent needs a secret the operator has to type: for `request_secret`, or
for a question of an Agent question that asks for a secret. The value goes to the daemon, never to the agent, the
transcript or the logs, and the agent gets a Secret placeholder.

**Secret placeholder**:
The `{{secret:<n>}}` token a Session's agent gets in place of a secret: one the operator typed in a Masked field,
or one the console swapped out of a file, page or Keychain item it read. The daemon keeps the value in memory for that
Session and swaps it back in only inside a call it runs itself, such as a connection test or a save. Masking covers what
the operator sees; a Secret placeholder covers what the agent gets.

**Pasted secret**:
A key, token or connection-string password pasted into the composer. The daemon keeps it for the Session as it keeps a
Masked field's answer, and the message carries its Secret placeholder, drawn as a chip naming the kind. Its dialog
offers Remove from message, Keep masked, and Paste as is while the page still holds the value.

**Secret reference**:
A stored value that names where a secret lives instead of holding it: 1Password's `op://<vault>/<item>/<field>`. It
may stand for a whole Keychain item or for a string inside one, such as an MCP Server's env var or a Connection's
password. The Keychain keeps the reference; the daemon reads the secret through its Secret provider at each use, keeps
it in memory for five minutes and masks it from then on. The reference itself is not masked.
_Avoid_: secret link, vault path

**Secret provider**:
A password manager the console reads Secret references through, picked by the reference's prefix. 1Password, through
its `op` CLI, is the one there is. Settings › Secrets shows whether it is installed and signed in, and the account it
reads from.

**Secret check**:
Reading one Secret reference afresh to see that it resolves. It says how long the secret is, never what it is.

**PR Session**:
The one Session of a pull request, in a detached worktree at its head commit, where Review PR, Check replies, Address
comments and a thread's own buttons run, one Round after another, until the operator deletes it. The first press makes it and
every later press posts into it, so the agent keeps what it learned. A Round's opening prompt holds the brief and names
the Trigger skill to follow, and the operator may steer the agent in the chat. An older Session of the pull request stays in its list and is never reused.
_Avoid_: PR action Session, job, pass

**Round**:
One press of those buttons inside the PR Session: its action, threads and head commit, ending in one console tool call that
commits, pushes, replies, resolves or posts on the Git host, as the operator. A Round is not submitted until that call has
posted everything. A press on an idle Session replaces a Round that never submitted.

**Agent Review**:
The record of a review submitted from a PR Session: a verdict (approve, request changes or comment), findings rated
critical, high, medium, low or info and a full report, tied to the commit it read and the target branch commit it compared
with. Each finding is posted to the Git host on its line, and the verdict and report as one comment. A newer commit makes
it stale. The operator may add a **Review note** when starting it: free text the agent reads with the pull request, such
as where to look or a related pull request to read first. The note narrows the review; the checks its Trigger skill lists
stay.

### Connections

**Connection**:
A database or stream the agent may use, with an Access Level. There is no Connections page: the agent in any Session but
a PR Session saves, edits and deletes Connections with the Setup tools. It saves a database the operator gives it, or one
it finds on this machine or in a project's files, without asking first, once a check shows it answers. Every Session and
every run reaches every Connection whose Access Level is not none.
_Avoid_: datasource, DB

**Connection type catalog**:
The list of every Connection type the console knows, one entry each: its id, Category, name, description, icon, config
fields, Secret kind, server package, the Access Levels it allows and why one is missing, the URL schemes it reads and
the signs that find it on this machine. The Setup tools, the REST routes, the local database scan and the daemon's launch
all read it. A new engine is one entry and one Recipe.
_Avoid_: driver list, engine registry

**Category**:
The group a Connection type sits in: Relational, Files, Cloud, Analytics, Key-Value and Document, or Other.

**Recipe**:
How a Connection type's MCP Server starts, kept in the daemon beside the catalog: its command line and env vars at each
Access Level, and the one read that checks it. A catalog id with no Recipe does not compile.

**Secret kind**:
What a Connection type's secret holds (a password, a whole connection string, a key file, or nothing for a type that
signs in another way, such as a SQLite file or Redshift through an AWS profile) and whether a Connection of the type
needs one.

**Server install state**:
Whether a Connection type's server package is on this machine: installed, missing, installing or failed, or none for a
type with no server. Types that start the same package, such as every engine on dbhub, share it. The daemon looks once
and keeps it in memory; `POST /connection-types/:id/install` installs a missing one, and a server package installs on
its first start anyway.

**Access Level**:
What the agent may do on a Connection: none, read, or read and write. The operator names it to the agent in a Session;
left out, a new Connection gets the most restrictive level its type offers that still lets the agent read (read where
the type offers it, else none). The Connection's server launches with it. A type allows read only when its server
enforces read-only at launch, by refusing statements that write, by the database's own read-only mode, by loading only its read tools, or by more than one of these; the
catalog says why a level is missing. None keeps the Connection out of every run; nothing asks before a write it allows. A Connection has no
Environment or PROD label: what it reaches is up to its Access Level alone.

**MCP Server**:
A server registered in Claude Code that gives the agent tools (Slack, Atlassian, a database). The
console registers it in the Claude Code home and in every Claude account. It exposes tools; it does not sign anyone in. Integrations lists them beside the Connectors; a Connector or a Connection adds them.

**Start with every Session**:
A switch on a stdio MCP Server the launcher starts. Off, the default, the server waits for a Session's first call to it:
until then the launcher answers the agent with the tools the server listed at its last start, kept 4 hours. On, it starts
with every Session, as an http server or one of the console's own helpers always does. The Probe starts every server.

**Probe**:
A short Agent SDK session that reads which MCP Servers connect and which tools they give, then
stops before the model runs.

**Connector**:
An outside service the operator signs in to, a Log folder, an AWS profile, a Loki data source or a New Relic account it reads logs with, or an AWS profile Sessions reach AWS with: Datadog, Jira, GitHub, GitLab, Bitbucket, Slack, Sentry, Shopify, slashdocs, Google Docs, Google Sheets, Google Drive, OpenTelemetry logs, CloudWatch logs, Loki logs, New Relic logs, Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, AWS, Azure DevOps, Outlook, Teams, Gmail. It holds the sign-in, folder, profile, data source or account and registers the service's MCP Server when it has one. Each service is reached through a CLI or an MCP Server, and the daemon reads a Log folder. CloudWatch logs is read by the daemon with the AWS CLI and has no MCP Server; Sessions reach CloudWatch through the AWS Connector's. Loki logs and New Relic logs are read by the daemon through the hosted MCP Servers of Grafana Cloud and New Relic, or, for New Relic logs when the operator gives a User API key, through New Relic's own API. All are connected, checked and disconnected in Integrations, the one place a source is connected.

**Delete (Connector)**:
Removes everything the console keeps for a Connector, so the next Connect starts fresh: its MCP Server from every Claude Code folder, with Claude Code's sign-in to it there, every Keychain item the console holds for it, its settings back to their defaults, and its status and check history. Disconnect stops the console using it and keeps most of its settings and stored keys. Delete revokes nothing at the service and leaves the operator's own CLIs signed in. _Avoid_: Remove, which on an MCP Server keeps it listed to sign in again.

**Slack app**:
The Slack app the Slack Connector signs in through: Claude's app, the one Claude Code's Slack plugin uses, or the operator's own, named by its client ID and signed in with PKCE. Connect or Reconnect registers the `slack` MCP Server with the app chosen; the server's name and tools stay the same.

**Microsoft account kind**:
Which kind of Microsoft account the Outlook Connector signs in with: work or school, or personal (outlook.com, hotmail.com,
live.com, or one made on another address). The pane calls it Microsoft account. The operator picks it before Connect, and it stays once the sign-in lands. Teams signs in with a work or
school account only.

**IAM Identity Center profile**:
An AWS profile that signs in through AWS's access portal. The operator can add one from the AWS or CloudWatch logs pane;
the console writes it into the AWS CLI's config, and Connect signs it in with `aws sso login`.

**Google bridge**:
The stdio MCP Server the console registers for a Google Connector. It keeps nothing on disk: the launcher hands it the Connector's refresh token from the Keychain, and it mints access tokens and answers each tool call from the product's REST API. One Google sign-in serves every Claude account and CLIProxy.

**Result**:
The rows one Connection gave for one question about data, shown as a table under the Connection's name in the Session.

**Comparison**:
The agent's match of Results from two or more Connections on one key: one row per field, with the
rows whose values differ marked.

**Action Log**:
The record of every action the agent took outside its own process: query, shell command, git command,
message, ticket, PR. Each row is written before the action runs, and a stored secret in it reads `[redacted]`. It is
never pruned.
_Avoid_: audit trail, history

### Console

**Service manager**:
What keeps the installed daemon running and starts it at login: launchd on macOS, the systemd user manager on Linux and
Task Scheduler on Windows. `ops-console start` and `stop` act through it. On Linux with no systemd user manager the
daemon runs as a plain background process until logout.

**Start at login**:
The Service manager starting the installed console when the operator logs in, and again if it stops. macOS lists it as
Ops Console under App Background Activity, where the operator switches it; on Linux and Windows Accounts & Privacy turns it
on and off. A dev build never starts at login.

**Administrator access**:
The console's power to run commands as the machine's administrator: password-free `sudo` for what the console starts on
Linux and macOS, from the sudo password kept in the Keychain, and an elevated daemon on Windows. On Linux and macOS a run
is told to use `sudo -A`, which reads the password through `SUDO_ASKPASS`. On by default on every OS and every install,
waiting for the operator's one-time grant until given; only `ops-console admin off`, Turn off or `OPS_CONSOLE_NO_ADMIN=1`
turns it off.

**Keychain**:
The OS secret store the console keeps its secrets in: the login Keychain on macOS, the Secret Service (GNOME Keyring or
KWallet) on Linux and Credential Manager on Windows.
_Avoid_: vault, secret file

**Resource notice**:
The Sidebar card that says the daemon's machine is in trouble: Low on memory, Almost out of disk space, Machine
overloaded or Disk I/O waits. It shows `severe` levels only. Each browser can hide it until it clears, for an hour, or
until tomorrow.

**Keep awake**:
The daemon holding the machine's sleep off while an agent works, and for 60 seconds after: `caffeinate` on macOS,
`systemd-inhibit` on Linux, `SetThreadExecutionState` on Windows. A run waiting on the operator does not count.

**Reclaim**:
Rebuilding `state.db` with `VACUUM` so its free pages go back to the disk. Settings offers it once 1 GiB is
reclaimable, and holds and pauses runs while it rebuilds. `ops-console doctor` stops the daemon for it instead.

**Doctor**:
`ops-console doctor`, which checks the Service manager, the data folder, the database, the free disk and the daemon's
port, and offers repairs.

**Service environment**:
`service.env` in the data folder: `KEY=VALUE` lines the daemon adds to its environment at each start. It cannot set
`PATH` or the console's own variables, and it survives updates and `uninstall`.
_Avoid_: env file, dotenv

**Memory protection**:
The systemd drop-ins `ops-console service protect` writes on Linux so the OOM killer ends agents, MCP servers and
terminals before the daemon. The daemon raises what it starts to `oom_score_adj` 300.

**Background activity**:
The profile (Balanced, Performance, Battery saver, or Custom after Advanced changes) that sets how often the daemon
fetches Repos open in a browser and checks agent providers, and whether it pauses them while the machine is locked, in
Low Power Mode or on battery.
_Avoid_: power mode, energy profile

**Visibility lease**:
A browser tab's claim, renewed every 75 seconds while it is visible, that it shows some Repos. The background Git fetch
fetches only Repos under a live lease.

**Trace file**:
`traces/daemon.trace.ndjson` in the data folder and its rotated copies: every Trace span, one per line, which
`ops-console trace summary` reads.

**Storage cleanup**:
The daemon's sweep, at start, hourly, on a settings change and on Delete now, that removes Session worktrees and folders
of Sessions without a Repo by the Worktree cleanup rules, and rotated logs by Logs retention. It never deletes a branch.
_Avoid_: garbage collection, prune

**Worktree cleanup rules**:
Inactive, Settled, Merged, Unchanged and Delete worktrees with deleted Sessions, with the Keep worktrees with local
changes mode. Set in Settings › Worktrees; each Repo inherits them, turns them off or sets its own.

**Orphan worktree**:
A folder among the data folder's Session worktrees, or Sessions without a Repo, that no Session names. Delete now lists
it and never removes it.

**Start-up queue**:
The background work the daemon holds back while it boots, such as the first MCP Probe, the usage poll and the Scans a stopped
daemon missed. It opens once the port listens and runs two tasks at a time.

**Keychain wait**:
A Keychain call the OS has not answered, usually because it waits for the login password. The console shows it after
10 seconds and fails the call after 60.

**Keychain handover**:
The first start of a new version taking the Keychain items from the previous version's app, so macOS does not ask for the
login password once per item. macOS only: on Linux and Windows the items belong to the user.

**Handover refusal**:
The console declining a Keychain handover because the previous app failed its check. It shows on Accounts & Privacy,
under On this machine, until the next start.

**Brew entry command**:
The `ops-console` command Homebrew installs. It installs the matching app into the home folder on first run and after
an upgrade, then runs the command typed.

**Tap**:
This repository's `Formula` folder, which holds the console's Homebrew formula and which `brew tap` adds by URL.

**Bucket**:
This repository's `bucket` folder, which holds the console's Scoop manifest and which `scoop bucket add` adds by URL. Its
entry command works on Windows as the Brew entry command does.

**Tip**:
The words a control, status or label shows on hover or keyboard focus: what it means, what pressing it makes the
agent do, or why it is off.
_Avoid_: tooltip

**Update**:
Installing a newer release of the console over the running one, which then restarts on it. With **auto-update**
on, the console installs one by itself once no agent run is going.
_Avoid_: upgrade

**Version notice**:
The banner above every page while the page and the daemon run different versions, as a page kept open across an Update
can. It names both and offers Reload when the daemon is newer, `ops-console update` when it is older. Closing it hides
that pair of versions for good.

**Desktop alert**:
A notice the operator's browser or the desktop app shows while the console is not in front: a Session event under
**Session notifications**, a device pairing, or a Connection or integration that starts failing or answers again (its own
switch). Clicking one brings the console to the front and opens what it is about: the Session, the integration or the
Remote access tab. One about a Connection opens Sessions, where the operator asks the agent to fix it.
_Avoid_: push

**Session notifications**:
What a Session's events do in this browser, one setting with four choices: Off, Notifications only, Sound only, or
Notifications with sound. The events are a completed turn, an Approval, a question or Masked field, a usage limit and a
failed run (docs/specs/notifications-by-event.md).
_Avoid_: alerts, chime

**In-app notification**:
A toast in the console, while it has focus, for an event of a Session the operator is not looking at, with Open Session.
_Avoid_: banner, popup

**Notification badge**:
The count of Sessions with an unread Desktop alert: a red disc on the browser tab's icon, the desktop app's dock count,
or its taskbar overlay on Windows. Focus on the console clears it.
_Avoid_: unread count

**Remembered view**:
What the operator picked, ticked, typed or opened on a page, kept until they change it, through page switches,
reloads and reopening the console.
_Avoid_: saved state, preferences

**Display size**:
How large this browser draws the console, as the browser's own zoom would: Small (80%), Medium (90%, the default) or Large
(100%). Set in Settings › Appearance, and kept by the browser.
_Avoid_: zoom, font size

**Dropdown**:
The console's pick-list: a button showing the current choice that opens a floating list of options, the current one
tinted and ticked. Every choice from a list uses it; no page shows the OS's own select menu.
_Avoid_: select, combo box

**Diagnostics**:
The Settings tab that shows the daemon's own health: its log, Trace spans, Recent failures, CPU and memory, Child
processes, Logging, OTLP export and Feedback, and Daemon errors: requests that failed, failed runs and failed Scans
since the daemon started. Agent runs stay on the Activity page's Failed runs and Insights, which it links to.
_Avoid_: maintenance, debug page

**Trace span**:
One timed piece of the daemon's work, an API request, an agent run or a Scan, with a name, a start, a duration and, when
it failed, a cause. A request's name is its method and route pattern, never its address. The latest 5,000 stay in memory.
_Avoid_: trace, request log

**Child process**:
A process the daemon started, directly or further down: an agent's CLI, an MCP server, a terminal or Session process,
or another helper. Diagnostics lists them by name, never by command line, and can interrupt or stop one.
_Avoid_: subprocess, task

**OTLP export**:
Sending Trace spans, daemon log lines and metrics to an OpenTelemetry collector over HTTP, as JSON. A URL comes from the
environment or from Diagnostics; headers come only from the environment, so the settings hold no secret.
_Avoid_: telemetry, OTel sink

**Managed policy**:
What an administrator deploys for every user of a machine: a policy file, a macOS configuration profile or the
Windows Group Policy registry key. The daemon reads it once at start; one it cannot fully enforce, or two sources at
once, stops the daemon. It sets Managed settings and limits: the Access ceiling, allowed agents, Remote access modes,
OTLP export, layout commands, updates and outside MCP clients. `GET /policy` and `ops-console policy` show it.
_Avoid_: admin policy, enterprise config

**Managed setting**:
A setting the Managed policy sets. Locked, it reads as the policy says, shows the Managed by note and refuses a change
(409 `setting_locked`); not locked, it replaces the default until the operator changes it.
_Avoid_: enforced setting

**Managed by note**:
The line "Managed by <organization>" beside a Managed setting or a limited control, with the policy's support link.

**Access ceiling**:
The highest Access mode the Managed policy allows. A Session set above it is refused; a new Session starts at it.
_Avoid_: max mode

**Feedback report**:
A short report about Ops Console itself, kept on this machine: what it is about, what happened, what was expected and
the workaround, with the version, the OS and, from a Session, which tools its last turns called, never their input or
output. A Session's agent files one with `send_feedback` when the Feedback mode lets it; the operator writes one on
Diagnostics or with `ops-console feedback`. Nothing sends it: each opens a GitHub issue filled in for the operator to
file.
_Avoid_: telemetry, crash report, bug report

**Feedback mode**:
When a Session's agent may file a Feedback report: `off`, `on_request` (only when the operator asks, the default) or
`on` (whenever it hits a problem with the console's own tools or pages).

**Triage Session**:
An Anonymous Session whose agent looks into a problem with Ops Console itself. Its first message carries the triage
playbook, this install's facts (version, OS, data and log folders, the daemon's latest warnings and errors, masked) and
what went wrong, if the operator said. It drafts a GitHub issue; nothing is filed from it. The palette's Triage an issue,
Diagnostics and `ops-console triage` start one. A Verification is the agent's look at an Alert, not at the console.
_Avoid_: support chat, debug Session

**Remote access**:
The setting that lets machines other than the console's own reach it: `off` (the default, loopback only), `lan` (the
Remote port on every interface, plain HTTP) or `tailscale` (the Remote port behind Tailscale Serve, HTTPS on the
operator's tailnet). Only a Loopback client sets it.
_Avoid_: remote mode, sharing

**Tailscale card**:
What the Remote access tab shows when the operator picks Tailscale and Tailscale is not installed, not running or signed
out: what Tailscale is for, then the next step (Install Tailscale, or start it and sign in), and Check again, which turns
Remote access on through Tailscale once it runs.

**Remote port**:
The second listener Remote access opens, by default the daemon's port plus one. It never accepts the session token:
every request there needs a Device token, a Script token, a Socket ticket or a Media ticket, except the built UI, the
Pair page and pairing itself.

**Loopback client**:
A browser or the CLI on the console's own machine, signed in with the session token from the runtime file or with a
Sign-in. It holds every Scope and alone changes Remote access, makes Pairing codes and Script tokens, and revokes other
devices.
_Avoid_: local client, admin

**Sign-in**:
What a browser on this machine holds after `ops-console open`: a token the page got by swapping a Sign-in code, kept
across daemon restarts. It is a Loopback client. It ends after 30 days unused, or when the operator signs it out under
Browsers on this machine.
_Avoid_: browser session, login

**Sign-in code**:
The one-use, 60-second code `ops-console open` asks the daemon for and puts in the page's `#signin=` fragment, so the
session token never reaches a command line.

**Device key**:
A non-extractable P-256 key pair a browser makes when it pairs or signs in, where it has WebCrypto (HTTPS, or a page on
this machine). Its Device token or Sign-in token is bound to it, and every request carries a fresh proof signed with it,
so a copied token alone gets 401. A page over plain-HTTP `lan` has none, and its token stays a plain bearer.

**Paired device**:
A browser on another machine that swapped a Pairing code for a Device token. It has a name, Scopes and a route (`lan` or
`tailscale`). It expires after 30 days unused, and Revoke ends it at once.
_Avoid_: remote client, guest

**Require approval for new devices**:
The Remote access setting, off by default, under which a device that pairs waits as a Pending device until someone at
the console's machine approves it.

**Pending device**:
A Paired device waiting for approval. It may only read whether it got in, or cancel. Approve lets it in; Deny, Cancel
or 10 minutes without approval remove it, and it must pair again.
_Avoid_: unapproved device, guest

**Verification code**:
The 8-character code (`K7QF-M2XP`) made from a Device token that both the Pending device and the console's machine
show. The operator approves only when the two match. `ops-console devices approve` takes it in place of the id.

**Pairing code**:
The one-time credential a Loopback client makes for one Paired device: a link with a secret in its fragment, a QR of
the link and a 10-character code to type. Valid 10 minutes, once. Kept as a row, so it survives a restart, and listed
under Unused codes with Cancel until it is used, cancelled or expired.
_Avoid_: invite, pairing token

**Pairing address**:
The address, of those Remote access shows, that a Pairing code's link and QR use. The operator picks it and it is kept;
when it is no longer one of them, the first address is used.

**Device token**:
The long-lived credential of a Paired device, sent as `Authorization: Bearer` to the address it paired with and nowhere
else, and bound to its Device key where it has one. The daemon keeps only its SHA-256.

**Scope**:
What a Paired device or Script token may do: `read` (always held), `sessions`, `terminal`, `browser`, `connections`,
`settings`, `accounts`, `updates` and `diagnostics`. Every route and socket names the Scope it needs, or Loopback only.
Scopes limit the routes a device calls, not what the agent does in a run it starts.
_Avoid_: permission, role

**Scope bundle**:
A preset that fills the Scope boxes: Read only (`read`), Standard (`read`, `sessions`, `terminal`, `browser`) and
Everything.

**Socket ticket**:
A 30-second, one-use credential a Paired device or a Sign-in swaps its token for, to open one socket.

**Script token**:
A scoped bearer token for a script, made on this machine with a name, Scopes and a lifetime of 1 to 365 days. It works
on the daemon's own port and on the Remote port, holds only its Scopes and opens no socket. Revoke ends it.
_Avoid_: API key, personal access token

**Media ticket**:
A 5-minute credential for one GET path, which a `<video>` or `<audio>` element carries as `?media_ticket=` since it sends
no header. It answers as the client that asked for it, so a video streams and seeks without loading whole.

**Server-internal file**:
A file in the console's own data that no route naming a file, and no `read_local_file`, will read: `runtime.json`,
`service.env`, the database files in the data folder, and `/dev/fd`.

**Session token**:
The per-start credential in the runtime file. Accepted only on the daemon's own port, never on the Remote port.

**MCP endpoint**:
`/mcp`: the console's Sessions served to MCP clients over Streamable HTTP, with six tools (`list_sessions`,
`read_session`, `start_session`, `send_message`, `get_milestones`, `tool_search`). On the daemon's own port it takes an
MCP client's token; on the Remote port only a Device token, with its Scopes. The Managed policy can close it.

**MCP client**:
An agent or program outside the console (Claude Desktop, Cursor, a script) that calls the MCP endpoint, signed in by
OAuth after the operator allows it on the approval page, or with a Client token. It acts as a Loopback client limited
to the endpoint's tools; a message it sends runs as the operator's. Settings › MCP clients lists it with Revoke.
_Avoid_: external agent, MCP consumer

**Client token**:
A long-lived credential for an MCP client that cannot sign in by OAuth, made in Settings › MCP clients and shown once.
It does not expire; Revoke ends it. The daemon keeps only its SHA-256.
_Avoid_: API key, MCP token

**Milestone**:
A Session event an MCP client catches up on: a run ended (done, failed, stopped, usage limit) or the Session needs the
operator (an Approval, an Agent question, a Masked field).

**Milestone feed**:
The last 1,000 Milestones, kept in memory, each with a cursor. `get_milestones` and `GET /milestones` return those after
a cursor, oldest first; a cursor from an earlier start or older than the oldest kept answers `reset: true`.
_Avoid_: event stream, notifications

**Environment**:
One console as other consoles see it: an id made once per data folder that stays the same across restarts and updates,
its Environment label, version, platform, Machine kind and what it can do for other consoles.
_Avoid_: host, machine (for the console), instance

**Environment label**:
The operator's name for an Environment, or else the machine's own name. Settings › Environments renames it, and Use
`<name>` hands it back to the machine's name.

**Machine kind**:
What an Environment runs on, read from the host, most specific first: WSL, container, cloud, virtual machine, laptop,
desktop or server.

**Linked environment**:
Another console this one reaches for the operator: over SSH, in a WSL distribution, or as a Console link. It moves
through Connecting, Connected, Waiting for approval, Needs a password, Disconnected and Failed. An SSH or WSL link holds
every Scope there.
_Avoid_: linked machine, remote host, linked daemon

**Console link**:
A Linked environment made from another console's pairing link. It is a Paired device of kind `console` there and holds
the Scopes its Pairing code gave.

**Link token**:
The Device token a Console link got by pairing, kept in the Keychain under `environment-link:<id>`, never in the
database.

**Environment switcher**:
The control at the top of the sidebar that names the environment a tab shows and switches it: this console or a
connected Linked environment. Each tab picks its own. `mod+shift+h` opens it.
_Avoid_: host picker, machine menu

**Delegated task**:
A Session an agent starts on a Linked environment with `delegate_task`, at no more than its own Session's Access mode.
Its card in the asking Session shows its state (Working, Waiting on you, Done, Failed, Lost), newest reply and question.
_Avoid_: remote task, sub-session

**Environment tools**:
The tools an agent calls on a Linked environment through `environment_call`: `read_environment`, `list_repos`,
`list_sessions`, `read_session`, `send_message` and `stop_session`.

**Linked-environment fencing**:
The rule that a Console link holding fewer than every Scope reaches, through the Environment tools, only the Sessions it
started there.

**Link request**:
A card an agent puts in its Session with `request_environment_link`, asking the operator to link a machine, pick one
already connected, or decline.

**Machine handoff**:
Moving a Repo Session to a Linked environment: its branch and uncommitted work go as a git bundle, the conversation as a
note, and a new Session opens there. The Session here stays, with a note of where it went.
_Avoid_: migration, teleport

**Guest link**:
A link, `<address>/guest#guest=<token>`, that shows one Session to someone who has not paired, for 24 hours or until
End link. Needs Remote access on.
_Avoid_: share link, public link

**Guest token**:
The credential in a Guest link: the share id signed with a key made once per data folder, never stored. Accepted on
`/api/guest` only.

**Guest proposal**:
A message a guest writes on the Guest page, with their name and up to 3 images. It waits as a card in the Session until
the operator sends it as their own message or dismisses it.

**Desktop app**:
The Electron app that shows the console on this machine in a window of its own. It attaches to the daemon, starting it
through the installed command if needed, opens Desktop links, has native menus and updates itself from GitHub Releases.
It holds no daemon of its own (ADR 0016). Its main window has the Window bar in place of the system's title bar.
_Avoid_: Electron app, desktop client

**Window bar**:
The title bar the Desktop app's main window draws in place of the system's, as t3code's: a 40 px strip across the top
that drags the window, with the macOS traffic lights inset on its left, or the Windows and Linux window buttons on its
right in the page's theme. Session windows and browser tabs have the system's bar or none.
_Avoid_: title bar, drag region

**Appearance mode**:
Light, Dark or System, which follows the machine's setting as it changes. Set in Settings › Appearance; the sidebar's
light/dark button picks Light or Dark. Kept by the browser.
_Avoid_: theme, color scheme

**Theme**:
A named set of colours the console draws in, for light, dark or both, with optional Custom CSS. Settings › Appearance
picks one for light and one for dark from the standard theme, the built-ins, the Published themes and the Custom themes.
Kept by the browser.
_Avoid_: skin, palette

**Custom theme**:
A Theme this browser keeps: made in the Theme editor, duplicated, or imported from a file or Open VSX. Other browsers
don't see it until it is exported or published.

**Published theme**:
A Theme in a file in the data folder's `themes/`, with an optional background image beside it. Every browser of the
console lists it. Written by the API, `ops-console theme set`, the agent's `set_theme` or by hand.

**Environment theme**:
The Theme, and the Appearance mode, set for every browser of the console. Each browser switches to it once when it is
set, then keeps whatever the operator picks there afterwards.

**Theme editor**:
The floating window that makes and edits Custom themes over any page, so the colours show in place as they change.
Opened from Create theme, Edit, or its shortcut.

**Session row layout**:
Which pieces of a Session row show on which of its three lines in the Sessions list, and which are hidden. Set in
Settings › Appearance › Session rows, and kept by the browser.

**Desktop link**:
An `ops-console://` link the Desktop app opens: a Session, a pull request, or the pairing link of a console on another
machine.
_Avoid_: deep link, protocol link

**Interface language**:
The language the console's own text is in: English, or one of the ten others t3code ships (German, Spanish, French,
Japanese, Korean, Polish, Brazilian Portuguese, Russian, Swedish, Simplified Chinese). Each browser keeps its own choice
in Settings › General › Language. System default follows the OS's languages in the Desktop app and the browser's
elsewhere. What the agent writes, and names such as a Repo's or a Connection's, stay as they are.
_Avoid_: locale (for the setting), translation

**Message catalog**:
The interface text for one language, kept by area: the English source in the code, and a file per area for each other
language. A message missing from a catalog shows in English. Catalogs other than English are machine translated and
flagged for review until a speaker checks them.
_Avoid_: strings file, dictionary

**Time format**:
The clock times show on: System default follows the host's own, or 12-hour or 24-hour whatever the host says. Kept per
browser. Times use the host's regional settings even when the Interface language is another.

**Device hub**:
The Settings › Devices switch, off by default, under which the console lists the iOS simulators and Android emulators
on its machine and starts and stops them. In this sense a device is a simulator or emulator, never a Paired device.
_Avoid_: simulator panel

**Agent device access**:
The Settings › Devices switch, off by default and only on while the Device hub is, that gives the agent in the
operator's chat the device tools: list, start and stop devices, open a link on one, picture its screen.

**Device source**:
A place devices come from other than the console's machine: a Mac over SSH, Expo Simulators, or a Simlock pool. Saved
with a name; its token is in the Keychain. Save and Check ask it what devices it has.
_Avoid_: device host
