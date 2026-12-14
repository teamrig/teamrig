# OpenCode v2 as an agent host: the study

> **Status: proposed** (written 2026-12-12, agreed on 2026-12-13 in
> [#3367](https://github.com/teamrig/teamrig/issues/3367#issuecomment-7674167799)). It becomes **accepted** when this
> study's pull request merges. This is a design record, not a description of how teamrig works today: nothing here is
> built yet. Facts marked **(live)** were read on OpenCode **2.5.1** on native Windows and in WSL2 Ubuntu 26.04. Facts
> marked **(docs)** rest on the documentation alone and stay unproved until the proofs below run. An earlier read on
> 2.0.26 lacked the shell session id, the `CLAUDE.md` fallback and the turn-end hook, which is why 2.5.1 is the minimum.

The agreement settled the minimum version, the slice order and the bridge shape. OpenCode **2.5.1** is the minimum,
and an older build is refused with a notice naming the version found. The slices run in the order in [The port, in
slices](#the-port-in-slices), so the guards come before install and setup, and the install-first pair is rejected.
The bridge stays a thin shim that fails closed and never runs per model call. The points this review still settles,
and the proofs still open, are listed once under [Open points for this
review](#open-points-for-this-review).

teamrig runs inside Claude Code today, and the [Codex study](codex-host-study.md) and [Antigravity
study](antigravity-host-study.md) set two more hosts against it. This page does the same for OpenCode v2, the
terminal agent from the OpenCode project: every Claude Code touch point teamrig relies on, set against what OpenCode
v2 offers, the feature each one feeds, what each host port must hold, and what it would take to carry teamrig there.

Read on 2026-12-13: teamrig at `main` (`b8db8d03c`), OpenCode **2.5.1** live on native Windows and in WSL2 Ubuntu
26.04, and the OpenCode documentation site as served on 2026-12-12, when the npm package `@opencode/cli` was at
2.5.1.

OpenCode v2 is a fresh design from the V1 CLI. A plugin is TypeScript that runs inside the OpenCode server and
registers hooks in process. A single background server per user owns sessions, configuration, permissions and tool
execution, and every local client connects to it. Sessions live in one SQLite database. The terminal has a TUI, and
`opencode run` is its one-shot form.

Contents:

- [The verdict](#the-verdict)
  - [Minimum OpenCode version](#minimum-opencode-version)
- [What an OpenCode user can do today, by hand](#what-an-opencode-user-can-do-today-by-hand)
- [Every feature, by host](#every-feature-by-host)
- [Hook events](#hook-events)
- [What each host port must hold](#what-each-host-port-must-hold)
  - [The bridge plugin](#the-bridge-plugin)
  - [The writers and the person's setup](#the-writers-and-the-persons-setup)
  - [Transcripts and usage: no SQLite reading](#transcripts-and-usage-no-sqlite-reading)
- [Budget, context and the other values a host supplies](#budget-context-and-the-other-values-a-host-supplies)
- [The blockers](#the-blockers)
- [What OpenCode cannot carry](#what-opencode-cannot-carry)
- [One team on several hosts](#one-team-on-several-hosts)
- [The port, in slices](#the-port-in-slices)
- [Proofs on a live OpenCode host](#proofs-on-a-live-opencode-host)
- [Sources](#sources)

## The verdict

OpenCode v2 is a closer host than Antigravity in its plumbing and farther in its session model. Its plugin hooks are
in-process TypeScript, so a guard can refuse a tool call with a thrown error or a permission effect, and a reply can
rewrite a tool's result. It has a prompt hook that can edit the prompt before admission, a context hook that can add
system text and remove tools before every model call, per-call token and cost events, native `AGENTS.md` and a lone
`CLAUDE.md`, skills in both `.opencode/skills` and `.claude/skills`, and Markdown agents. It also sets
`OPENCODE_SESSION_ID` and `AI_AGENT=opencode` in the shell, and has an experimental turn-end hook
(`experimental.idle`) that can admit a synthetic message and keep the turn going. It still has no session-start,
session-end, helper-start or helper-stop hook, no status-line command, no week or quota reading, and no per-session
transcript files.

Of teamrig's 60 host features, 8 work as documented, 41 need a named change, 8 have only a nearest route and 3
cannot be carried. The split is counted against `HOST_FEATURES` at `b8db8d03c` (0.560.0), and it still holds at
`5c0f2d5c9` (0.563.1): `src/features` last changed in `867b2072f`.

What fits well: `tool.execute.before` refuses a call by throwing, and a permission `evaluate` hook denies a call with
a message the model reads; both fire inside subagents **(live)**. `tool.execute.after` can replace a result, so output
redaction has a route Claude Code's PostToolUse uses and Antigravity lacks. `session.context` can push system text and
delete tools at every model call, which carries the team rules and inbox without a session-start event. Sessions
resume by id. `AGENTS.md` and a lone `CLAUDE.md` both load **(live)**. All four plugin places work on a clean config
**(live)**. The Windows and Linux hook payloads are the same, apart from the shell program **(live)**. The shell
carries the session id and an agent mark, and `experimental.idle` gives a turn-end hook that can continue the run
**(live)**.

Six blockers stand before any claim that teamrig runs on OpenCode 2.5.1 (see [The blockers](#the-blockers)): a prompt
hook cannot refuse a prompt without a 500; a shell write bypasses a file guard; a project plugin receives events for
other locations while its hooks stay in its own; Code Mode nested calls reach the tool hook but not the permission
hook for a plugin tool, so a guard denies `execute`; the turn-end hook is `experimental.idle`, which can continue a
turn but is experimental and does not run after a failure or interruption; and sessions and usage live in one SQLite
database rather than transcript files.

Three losses have no fix today: a status-line command, the week and five-hour readings, and a review of a privileged
command typed outside the model's reach. The TUI offers slots and commands, but they are a different feature and
remain docs-only here.

The bridge is a thin shim: it maps each OpenCode hook input to a teamrig hook event, runs the hook launcher the other
hosts run, and maps the reply back, with no guard of its own ([the bridge plugin](#the-bridge-plugin)). Sessions and
usage are read from `session.export` and the events, not from the SQLite file, and no new package is needed
([transcripts and usage](#transcripts-and-usage-no-sqlite-reading)).

### Minimum OpenCode version

The adapter supports OpenCode **2.5.1 and newer**, and refuses an older build with a notice naming the version it
found. 2.5.1 is the minimum for four reasons: the shell carries `OPENCODE_SESSION_ID`, so the bridge can tie a shell
to its session; a lone `CLAUDE.md` loads, so a tree written for Claude Code needs no second rules file; a turn-end
route exists in `experimental.idle`, so the checks have somewhere to run; and one code path then serves every user
instead of a version branch for the session id and the instruction file.

**Recommendation:** the port goes ahead on the host ports, starting with a bridge plugin that filters every event by
session and directory and carries rules, prompts, tool guards and usage. Guards come after the shell write is
closed; Code Mode is denied with resource `*` until a nested call to a guarded catalog tool is proved. A team keeps
the sessions that must answer a wake or show a week meter on a host that has one until OpenCode's server API is
proved for both.

## What an OpenCode user can do today, by hand

One lead session keeps the team's task list. Nothing is guarded or metered, and no line wakes a session: each session
reads its own inbox.

1. Put the `teamrig` command on the path: clone the repository and add `plugins/teamrig/bin` to `PATH` (Node 22 or
   newer). The plugin's commands work as they do under Claude Code.
2. Describe the team in `~/.teamrig/teams/<team>/config.json` and tie the project to it with `.teamrig.json`, as in
   [Set up a team by hand](../setup-by-hand.md).
3. Give each session its name in teamrig's own files with `teamrig start --session <name>`. The shell carries
   `OPENCODE_SESSION_ID` and `AI_AGENT=opencode`, so teamrig can tie its name to the host's session id **(live)**.
4. Let OpenCode read the project's rules: put them in `AGENTS.md`, which loads natively **(live)**, or list them in
   the config `instructions` array. A lone `CLAUDE.md` loads too **(live)**.
5. Make teamrig's skills visible: copy or link the folders under `plugins/teamrig/skills/` into the project's
   `.opencode/skills/` or the config directory's `skills/`. `.claude/skills/` is read too **(live)**.
6. Start each work block with `teamrig start --session <name>`, and read the inbox with `teamrig inbox read --session
   <name>`: no hook shows the lines.

A new session is `opencode` in the project, which opens the full-screen TUI. A one-shot is `opencode run "<prompt>"`:
it prints the model's text and tool lines and exits. `--continue` reopens the project's last session, `--session
<id>` a named one, and `--fork` branches one; `mini` is a lighter interactive interface. `--model
provider/model#variant` and `--agent` pick the model and agent, `--auto` approves every permission not denied, and
`--title` names a one-shot session. All of these were read from the CLI help and the docs; the live read used `run`.

Four cautions:

- **A shared server owns everything.** One background server per user owns sessions, configuration, permissions and
  tool execution, and every client connects to it. A project plugin loaded there receives `ctx.event.subscribe`
  events for sessions at other directories, while its hooks stay in its own location **(live)**. The bridge must
  filter on the session id and directory; `--standalone` gives a private server for a probe or a test.
- **A prompt cannot be refused cleanly.** `session.prompt` can edit a prompt before admission, but a throw is an
  HTTP 500 and the client exits 1; the prompt is never admitted, and the person sees a host error, not a teamrig
  reason **(live)**. A secret can be redacted, not stopped with a readable refusal.
- **Code Mode can nest a call the permission hook does not see.** The `execute` tool runs JavaScript that calls
  tools from its catalog. A nested `search` and `opencode.models` call reached `tool.execute.before`, but
  `permission.evaluate` did not fire for the plugin tool **(live)**; the docs say nested built-in and MCP tools still
  enforce their own permissions **(docs)**. A guard that must cover a catalog tool should deny `execute` with
  resource `*`, which removes Code Mode and lists the tools directly **(live)**, or throw on the catalog tool in
  `tool.execute.before`.
- **`opencode run` cannot ask.** A permission that resolves to `ask` is auto-rejected in a non-interactive run, with
  a clear message and exit 0 **(live)**. A guard's `ask` therefore becomes a refusal there, and an interactive TUI
  run is the only place a person can approve.

Missing on this route, all named again below: the guards, the inbox shown at each prompt, wakes, the week meter and
pace line, refresh and restore, tab titles and the status line.

## Every feature, by host

Each row is one row of the host feature registry (`HOST_FEATURES` in `src/features/`), named by its id. Works: no
change needed. With change: works once the port's named change lands. Nearest: no parallel, the closest route named.
Cannot: no parallel; on an OpenCode host teamrig prints a notice instead, never goes silently off. In an adapter's
manifest a row is `supported` only with its live proof, `partial` until then and for a nearest route, and
`unsupported` for a cannot.

### Rules and context

| teamrig feature | Claude Code | OpenCode v2.5.1 | On OpenCode |
| --- | --- | --- | --- |
| Team rules, identity and live tasks at start (`rules.session-start`) | SessionStart `additionalContext` | no session-start hook; `session.context` runs before every model call with the system parts **(live)** and the docs let it push text **(docs)**; `session.created` is an event, not a hook **(live)** | with change: the start text pushed once per session at the first `session.context`, keyed by the session id |
| Every-turn rules files (`rules.instruction-files`) | `CLAUDE.md`, read natively | `AGENTS.md` from the working folder up to the project root, plus the config `instructions` array **(live)**; a lone `CLAUDE.md` loads too **(live)** | works with `AGENTS.md` or `CLAUDE.md` |
| The project's rules folder (`rules.rules-folder`) | `.claude/rules/*.md` | no rules folder; `instructions` accepts files, globs and URLs **(docs)** | with change: the folder becomes an `instructions` glob |
| Auto memory (`rules.memory`) | a file per fact and an index | none documented | nearest: team facts stay in teamrig's notes and skills |
| Size of the start text (`rules.start-size`) | bounded by the context window | no stated cap on `instructions` or a pushed system part **(docs)**; the context hook sees the whole system prompt **(live)** | with change: measure the assembled system prompt, and keep teamrig's part below the model's budget |
| Inbox lines, digest and budget line at each prompt (`inbox.prompt-line`) | UserPromptSubmit `additionalContext` | `session.prompt` receives `prompt.text`, `files`, `agents`, `skills`, `metadata`, `delivery` and runs once at admission **(live)**; the hook can edit the text **(docs)** | with change: the lines appended to the admitted prompt, or pushed as system text at `session.context` |
| Holding a compaction while a handover is written (`context.compact-hold`) | PreCompact `decision: block` | `session.compaction` runs for checkpoint summaries and can set `result` to supply the summary, but cannot stop the compaction **(live, docs)** | nearest: the handover is the supplied summary; the host's compaction cannot be held |
| Context size and refresh thresholds (`context.size`) | Claude transcript usage | per-call `tokens` and `cost` on `session.step.ended` **(live)**; `session.export` gives `info.tokens` and each message's tokens **(live)**; the experimental `session/{id}/context/usage` route gives the window limit, measured size, compaction trigger and per-part buckets **(live)** | with change: read the usage route, or sum the session's calls from the events or the export |
| How the CLI starts fresh (`context.refresh`) | clear, compaction or a new process | `/clear` and compaction are TUI commands; a new process with `--session` is the reliable fresh start **(docs)**; `session.compaction.*` events are visible to a plugin **(live)** | with change: restart by process, and read the handover after the first `session.context` |

### Guards and permissions

| teamrig feature | Claude Code | OpenCode v2.5.1 | On OpenCode |
| --- | --- | --- | --- |
| Push, package, database-write and directory-hop guards (`hooks.pretool-guard`) | PreToolUse on `Bash` and `PowerShell` | `tool.execute.before` gets `tool`, `sessionID`, `agent`, `messageID`, `id`, `input`, and a throw blocks the call **(live)**; `permission.evaluate` gets `sessionID`, `agent`, `action`, `resources`, `source`, `effect`, and a deny carries a message **(live)**; a compound shell command is split into separate `shell` resources **(live)**; a nested Code Mode call reaches `tool.execute.before` **(live)** | with change: the guard on `permission.evaluate`, with the shell resources as written; `tool.execute.before` for the tools the scanner does not split and for nested Code Mode calls; deny `execute` for any guarded tool its catalog reaches |
| Secret, service-role and pass-record guards on reads and edits (`hooks.file-guard`) | PreToolUse on `Read`, `Grep`, `Write`, `Edit` | `permission.evaluate` actions `read`, `edit`, `glob`, `grep`, `shell`, `skill`, `subagent`, `question`, `webfetch`, `websearch`, `execute` **(live, docs)**; `edit` covers `write` **(live)**; a shell write is not an `edit` and needs the shell guard **(live)**; a denied write was still written through the shell **(live)** | with change: the action map; a write through the shell meets the core's shell-command guard, the one Claude Code's `Bash` and `PowerShell` lines meet, never an OpenCode-only scanner; this is still a blocker |
| Privileged commands on review (`hooks.exec-review`) | exec guard, review typed in the mod | no review surface; a deny or an `ask` is the whole reply; a non-interactive run turns `ask` into a refusal **(live)** | nearest: refuse `teamrig exec` on OpenCode until a review route exists |
| Read-only commands run without a prompt (`hooks.readonly-allow`) | PreToolUse bare `allow` | a permission rule can allow a resource, and `evaluate` can set an effect **(docs)**; the live read only proved deny **(live)** | with change: allow rules for the read-only list, or `effect: "allow"` from the hook, unproved |
| Refusing a question to the person when asks are off (`hooks.ask-refuse`) | PreToolUse on `AskUserQuestion` | the `question` tool is in the tool list **(live)**; `tool.execute.before` sees it, and a throw blocks it **(live for throws generally)** | with change: deny the `question` tool while asks are off |
| Refusing permission prompts when asks are off (`hooks.permission-refuse`) | PermissionRequest `behavior` | `permission.evaluate` runs before the prompt and a deny skips it, with a message **(live)** | with change: deny every action while asks are off |
| Redacting a secret in tool output (`hooks.output-redact`) | PostToolUse `updatedToolOutput` | `tool.execute.after` gets `tool`, `status` and `result`, and can replace the result **(docs)**; the live read recorded the payload but did not replace it **(live)** | with change: replace the result, keeping its shape; a secret in the shell's own streamed output is not covered |
| A secret pasted in a prompt (`hooks.prompt-secret`) | UserPromptSubmit block | `session.prompt` can edit `prompt.text` before admission **(docs)**; a throw is HTTP 500 and the prompt is not admitted **(live)** | with change, and it stays `partial`: a secret is redacted, never refused, and a refusal cannot show a readable reason |
| Tool-end status and the missing-command hint (`hooks.tool-failure`) | PostToolUseFailure | `execute.after` with `status: "error"` and `error.message`, or `"completed"` **(live)** | with change: read the status; the missing-command hint from the error text |
| A sandboxed model's teamrig line run outside the sandbox (`hooks.sandbox-writer`) | a writer outside the sandbox | no sandbox is documented; the model runs with the user's own authority **(docs)** | works: there is no sandbox to escape |
| Permission deny lines, their doctor checks and trim (`permissions.deny-lines`) | `settings.json` | `permissions` is an ordered list of `{ action, resource, effect }`; last match wins; the file is `opencode.json(c)`, global or project **(live, docs)** | with change: a rules writer and its own doctor |
| teamrig's allowed routes synced into the rules (`permissions.allow-sync`) | `settings.json` allow rules | the same ordered list, effect `allow` **(docs)**; `~` is expanded for `read`, `edit` and `external_directory` only **(docs)** | with change: the same writer, with the host's own path expansion |
| Auto mode's grant of push and deploy routes (`permissions.auto-mode-routes`) | `autoMode.environment` | `--auto` auto-approves every permission not explicitly denied; there is no environment list **(docs)** | nearest: allow rules for the granted routes; teamrig never passes `--auto`, which is wider than teamrig's mode |

### Sessions

| teamrig feature | Claude Code | OpenCode v2.5.1 | On OpenCode |
| --- | --- | --- | --- |
| Open a tab on its model, effort and name (`sessions.open`) | `claude --model --effort --name` | `opencode` opens the full-screen TUI; `opencode run` is one-shot; `--model provider/model#variant`, `--agent`, `--auto`, `--title` **(docs, live for run)**; no effort flag, the model variant carries it **(docs)** | with change: a launch line per host; the name through `--title` or the title hook |
| Resume, restore after a reboot (`sessions.resume`) | `claude --resume <id>`, Claude transcripts | `--continue` resumes the last session and `--session <id>` a named one; the id and the context stayed the same across a live `run --continue` **(live)**; `--fork` branches a session **(live)** | with change: the id from `session list`; the same id resumes |
| The session's own id in the CLI (`sessions.identity`) | `CLAUDE_CODE_SESSION_ID` | the shell gets `OPENCODE=1`, `OPENCODE_SESSION_ID`, `OPENCODE_TERMINAL=1`, `AGENT=1` and `AI_AGENT=opencode` **(live)**; the id matches the one on `tool.execute.before` **(live)**; the shell tool's own description names `OPENCODE_SESSION_ID` **(live)**; the id is also on `session.prompt`, `session.context`, `permission.evaluate` and `tool.execute.before`, and not on `shell.create.before` **(live)** | works from `OPENCODE_SESSION_ID` |
| Waking an idle session (`sessions.wake`) | the mod submits a prompt | the server API and `ctx.session.prompt` can submit a prompt to a session **(docs)**; not proved from outside a plugin **(docs)** | with change: a wake through the server API, unproved |
| The checks and metering at a turn end (`sessions.turn-end`) | Stop hook | `experimental.idle` runs when the session finishes model work with no pending input and can admit a synthetic message that runs in the same execution **(live)**; it does not run after a failure or interruption **(docs)**; `session.retry` runs on a retry **(docs)** | with change: run the checks in `experimental.idle` inside a hard loop count; keep a post-turn check for a failed or interrupted turn; a host change to the experimental hook flags this row back to `partial` |
| Finding the session's process (`sessions.process`) | `claude` | one background server owns every session; `opencode run --standalone` is a private server **(live, docs)** | with change: the server process plus the session id, not one process per session |
| In-tab `/clear`, `/reload-plugins`, mid-turn refresh, `/teamrig`, bands, toasts (`sessions.in-tab`) | the mod | TUI plugins register commands, keymaps, dialogs, toasts, routes, tabs and slots **(docs)**; no OpenCode equivalent of the mod, and no live TUI read here | nearest: a TUI plugin command and toast, docs-only and unproved |
| Carried crons, scheduled wakes, plan, scratchpad (`sessions.carry`) | carried over a refresh | no cron or schedule of its own; teamrig's own notes carry them **(docs)** | with change: the handover names what to set again |
| A typed effort level written back (`sessions.effort-writeback`) | SessionEnd | no session-end hook; `experimental.idle` is turn-end, not session-end **(live)**; `session.ended` exists in the binary but did not fire on a normal `run` **(live)**; the model variant is in the request and the export **(docs, live for model)** | with change: read the variant from the request or the export |
| A failed turn told apart by kind (`errors.kinds`) | StopFailure and the API error text | `opencode run` exits 1 on a model error and 0 on a refused tool; `session.retry` runs on a retry and `session.execution.failed` is the event **(live, docs)**; `session.export` carries `outcome` and the HTTP status and error text are the other fields **(live)** | with change: classify from the status, the error text and the retry event |
| Tab titles and status circles (`tabs.title-status`) | hook `sessionTitle`, `terminalSequence` | the `session.title` hook fires when the host generates a title **(live)** and can set `result` **(docs)**; `--title` skips the hook **(live)**; a TUI slot `prompt.footer.status` or `home.footer.status` can show status **(docs)**; no title command and no per-tab circle API **(docs)** | nearest: the title through the hook or the API; the status as a footer slot, docs-only |
| Waiting-on-a-decision state (`tabs.waiting-state`) | Elicitation | `question` and permission requests are visible, and the TUI has `attention.notify` **(docs)**; no tab state field **(docs)** | nearest: a footer slot or a notification, docs-only and unproved |
| What one tab's processes hold in memory (`tabs.memory`) | the tab's process tree | sessions share one server process; a plugin can read its own memory **(docs)** | with change: measure the server, not a tab |
| Resend after an API error (`wake.api-retry`) | StopFailure | `session.retry` hook and `session.execution.*` / `session.step.ended` events **(docs, live for events)**; `opencode run` exits 1 on a model error **(live)** | with change: a bounded resend through the retry hook or a new prompt |

### Skills, helpers, plugin

| teamrig feature | Claude Code | OpenCode v2.5.1 | On OpenCode |
| --- | --- | --- | --- |
| Plugin skills (`skills.plugin`) | `skills/*/SKILL.md` | `.opencode/skills/<name>/SKILL.md`, listed in `<available_skills>` and loaded by the `skill` tool **(live)** | works |
| Team and session skills (`skills.team`) | `~/.claude/skills` | the project's `.opencode/skills/` and `.claude/skills/`, and the config directory's `skills/`, are all discovered **(live for the first two)** | with change: the config directory's `skills/` |
| A session's own skill listing (`skills.session-listing`) | `--settings` skill overrides | `session.context` carries the tools and the system parts, including `<available_skills>` **(live)**; a config `skills` array adds directories **(docs)** | with change: filter the listing per session from the context hook |
| Helpers and the rules at their start (`helpers.start-rules`) | SubagentStart, PreToolUse `Agent` | hooks fire inside a child session: a child write met `permission.evaluate` and `tool.execute.before`, the child session had `parentID` and the agent id, and `session.context` ran for it **(live)**; the rules can be pushed there **(docs)** | with change: rules pushed at the child's first `session.context`; no helper-start hook |
| teamrig's agent types (`helpers.agent-types`) | `.claude/agents/*.md` | `.opencode/agents/*.md` creates a subagent id, with front matter for `description` and `mode` **(live)** | with change: a converter |
| The CLI's files of a moved team (`move.host-files`) | project memory and team skills | `AGENTS.md` and `.opencode/skills/` or `.claude/skills/` **(live for both places)**; a config directory's `skills/` and `plugins/` **(docs)** | with change: move `AGENTS.md` and link the skills |
| teamrig's hooks file loads as shipped (`plugin.hooks-file`) | `hooks/hooks.json` | no hooks file: a plugin's `setup` registers hooks in process **(live, docs)**; the plugin can be a directory under `.opencode/plugins/` or the config directory **(live)** | with change: a generated bridge plugin (blocker 4) |
| Guards stay on across a teamrig update (`plugin.hook-trust`) | yes | a plugin under `.opencode/plugins/` loads with no trust step **(live)**; an update replaces the file and the next load takes it **(docs)** | works; the check still proves each guard fires |
| Install, update, version (`plugin.install-update`) | `claude plugin install`, `update` | a package in the config `plugins` array, or a directory; `opencode plugin add/list/check/update/remove` manages global package plugins **(docs)**; `ctx.app.version` gives the server version **(live)** | with change: an OpenCode package or a written directory |
| `teamrig` on the path (`plugin.cli-on-path`) | the plugin's `bin/` | not added | with change: setup writes a launcher |

### Budget

| teamrig feature | Claude Code | OpenCode v2.5.1 | On OpenCode |
| --- | --- | --- | --- |
| Finding transcripts (`budget.transcripts`) | `~/.claude/projects/<project>/` | one SQLite database, `opencode.db`, under the data directory **(live)**; `session.export <id>` gives `info` and `messages`, and `session list` gives ids and titles **(live)** | with change: a reader over the export or the API, never a parser of the database file |
| Per-call usage and W (`budget.usage`) | input, cache writes, cache reads, output | `session.step.ended` carries a step's cost and tokens, and `session.usage.updated` follows **(live)**; `session.export` gives `info.tokens` and each message's `cost` and `tokens`, with `input`, `output`, `reasoning`, `cache.read`, `cache.write` **(live)** | with change: an OpenCode weight set; W is per host |
| Model and effort share (`budget.model-share`) | per line | every assistant message and step names its model as `providerID/modelID#variant` **(live)** | with change |
| The week reading (`budget.week-reading`) | the status line's `rate_limits` | none: `opencode stats` totals sessions, tokens, cost and tools, with no plan or quota **(live)**; the experimental `usage/limits` route returned no reading **(live)**; no status-line command **(docs)** | cannot; no reading exists to show |
| Five-hour forecast (`budget.five-hour`) | the five-hour window | none **(live, docs)** | cannot |
| teamrig's status-line text (`budget.status-line`) | the status-line command | no status-line command; a TUI plugin can append to `prompt.footer.status` or `home.footer.status` **(docs)**; the TUI was not read live | nearest: a footer slot, docs-only |
| Helper weight (`budget.helper-weight`) | fitted on Claude Code | child sessions and their steps carry cost and tokens **(live)** | with change: fitted again on OpenCode |
| What a wake turn costs (`wake.cost`) | the prompt-cache lifetime and the measured turns | a submitted prompt is a normal turn, and its cost and tokens arrive on `session.step.ended` **(live for steps, docs for the wake)**; the cache lifetime is the provider's **(docs)** | with change: learned from OpenCode's own turns |
| Budget pools (`budget.pools`) | one per plan | one per provider and account, not per CLI: the model's provider decides **(docs, live for provider id)**; no quota API **(live)** | with change: pool by provider and account |
| The week and five-hour windows (`budget.windows`) | both | none **(live)** | cannot |
| Budget tuning (`budget.tuning`) | fitted on Claude Code | not known | with change: fitted on OpenCode |

### Windows, macOS and Linux

| teamrig feature | Claude Code | OpenCode v2.5.1 | On OpenCode |
| --- | --- | --- | --- |
| Native Windows sessions, Windows Terminal tabs (`os.windows-sessions`) | yes | a native CLI; sessions and the shared server ran on Windows **(live)**; the TUI's tabs were not read **(docs)** | works for sessions; tabs docs-only |
| Hooks on Windows (`os.windows-hooks`) | one `node` command | hooks are TypeScript in the server, so no `cmd` quoting; the shell is `powershell.EXE` and the command arrives as written **(live)**; a path with spaces works for the plugin, the shell cwd, read and write **(live)** | works |
| Sessions and hooks on Linux and macOS (`os.linux`) | yes | the same payloads in WSL2, shell `/bin/bash`, paths native to Linux **(live)**; the shell carries the session id and agent mark **(live)**; macOS was not read | works: Linux proved; macOS unproved |

## Hook events

teamrig's hooks file wires 15 Claude Code events. OpenCode has hooks for the prompt, the model context, compaction,
titles, retries, permissions, shell creation and tool execution, plus a server-wide event stream and
`experimental.idle` for a turn end. Eight of the 15 have a direct hook or event; the session-life events still have
none.

| Event | Feeds | OpenCode v2.5.1 |
| --- | --- | --- |
| SessionStart | register start, rules, handover after a refresh | no; `session.created` is an event and `session.context` runs before the first model call |
| UserPromptSubmit | inbox delivery, prompt secrets | yes, `session.prompt`; it can edit the prompt but cannot refuse it with a reason |
| PreToolUse | the guards, the helper gate | yes, `tool.execute.before` and `permission.evaluate` |
| PermissionRequest | prompts refused when asks are off | yes, `permission.evaluate` before the prompt |
| PostToolUse | output redaction, metering mid-turn | yes, `tool.execute.after` with a replaceable result |
| Stop | turn-end checks, metering | yes, `experimental.idle`, a turn-end hook that can admit a synthetic message and continue the same execution, but it is experimental and does not run after a failure or interruption **(live, docs)** |
| PreCompact | holding compaction for a handover | partly, `session.compaction` can supply the summary but cannot hold |
| PostCompact | tab status | `session.compaction.ended` is an event |
| SessionEnd | restore tracking, effort write-back | no; `experimental.idle` is turn-end, not session-end; `session.ended` exists in the binary but did not fire on a normal `run` **(live)**; the process or the API is the route |
| SubagentStart | helper rules | no; `session.created` carries `parentID`, and `session.context` runs in the child |
| SubagentStop | helper checks, helper metering | no; `session.execution.succeeded` for the child session |
| PostToolUseFailure | tool-end status, the missing-command hint | yes, `tool.execute.after` with `status: "error"` |
| Elicitation | the tab's waiting-on-a-decision state | no hook; `question` and `permission.asked` are the nearest signals |
| ElicitationResult | the same | no hook; the `session.form` API settles a form |
| StopFailure | resending after an API error | no; `session.retry` and `session.execution.failed` are the nearest |

OpenCode's event stream adds the detail the hooks lack: `session.step.ended` (per call cost and tokens),
`session.usage.updated`, `session.execution.started/succeeded/failed`, `session.tool.*`, `session.compaction.*`,
`session.created` (with `parentID`, agent and model), `session.instructions.updated`, `session.inbox.*` and
`session.renamed` **(live)**. On a normal `run` the last event was `session.execution.succeeded`; no `session.ended`
arrived **(live)**. The stream is server-wide: a plugin instance sees these for every session the server serves,
including other directories, while its hooks stay in its own location **(live)**.

## What each host port must hold

The host ports are the small interfaces teamrig's layer-2 design puts between its core and an AI CLI; Claude Code is
their first adapter. This is what OpenCode asks of each, and where it asks more than Claude Code, Codex and Antigravity
do.

| Port | On OpenCode | What it asks of the port |
| --- | --- | --- |
| `HookBridge` | a generated plugin directory under `.opencode/plugins/` whose `setup` registers the hooks and runs teamrig's hook launcher per event; the reply maps to a throw, a `permission.evaluate` effect, a prompt edit or a result replacement; the plugin is a shim with no guard, dependency or teamrig import of its own ([the bridge plugin](#the-bridge-plugin)) | a hook contract where a failure refuses a guard and is recorded elsewhere, never a silent allow; one guard hook per tool call; a filter on session id and a directory match through teamrig's own project lookup, because the event stream is server-wide; no session-start or session-end hook; `experimental.idle` for turn end **(live)**; a generated plugin rather than a hooks file |
| `ToolCallShape` | `shell` with the dialect from the OS, `read` and `write` with a path, `edit` with `path` and `oldString`/`newString`, `glob` and `grep`, `webfetch` and `websearch`, `subagent`, `skill`, `question`, and `execute`, whose nested calls reach `tool.execute.before` but not `permission.evaluate` for plugin tools **(live)** | the shell's command split into permission resources; `edit` covering `write`; a shell write treated as a write by the core's shell guard; `execute` denied for any guarded tool its catalog can reach, and the catalog read per agent |
| `Paths` | data, config, cache, state, db and log under the user's home; config moved by `OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME`; project `.opencode/` and a config `plugins/` directory **(live)** | a config scope shared by every project the server serves; a plugin loaded per location but events per server; a config directory a probe can move; no per-project transcript folder |
| `TranscriptReader` | one SQLite database, `opencode.db`; `session.export` as JSON with `info` and `messages`; `session list` with id, title, times and directory; `info` carries `outcome` and `time.idle` **(live)**; the export and the events are the reader's route, and the file is not read ([transcripts and usage](#transcripts-and-usage-no-sqlite-reading)) | a reader over the export or the API, not the database file; messages whose tool content has a state and a time; a session hierarchy from `parentID` |
| `UsageMeter` | per-call tokens and cost on `session.step.ended` and in the export; `session.usage.updated`; `opencode stats` with aggregate totals **(live)** | a weight set per host; no week or quota reading; a pool per provider and account; a cost in dollars that is not a plan reading |
| `StatusLine` | no status-line command; TUI slots `prompt.footer.status` and `home.footer.status` **(docs)** | either a slot in a TUI plugin, unproved, or a "cannot" with a notice; the port cannot carry the week and five-hour text |
| `SessionLauncher` | `opencode`, `opencode run`, `mini`, `--model`, `--agent`, `--auto`, `--continue`, `--session`, `--fork`, `--title`, `--format json` **(docs, live for run)** | `identity(env)` reads `OPENCODE_SESSION_ID` and `AI_AGENT=opencode` **(live)**; a one-shot run auto-rejects an `ask` and exits 0 on a refusal, so the launcher reads output and events, not the exit code alone; `--auto` has no environment list, and teamrig's launcher never passes it: it approves every permission not denied, wider than any teamrig mode |
| `HostPermissions` | ordered `{ action, resource, effect }` rules in `opencode.json(c)`, last match wins; actions `read`, `edit`, `glob`, `grep`, `shell`, `subagent`, `skill`, `question`, `webfetch`, `websearch`, `execute`; `~` expanded for three actions only **(live, docs)** | a rule writer and a doctor; the writer changes the allow list only and keeps the person's rules and comments; the deny lines stay the person's, named by the doctor; a shell guard that also catches a write through the shell; no environment list for auto mode ([the writers](#the-writers-and-the-persons-setup)) |
| `HostPlugin` | project and config `plugins/` discovery, the config `plugins` array, the singular `plugin` key, packages through `opencode plugin add`; no trust step **(live, docs)** | a generated plugin directory that merges with a person's own plugins without editing them; a reload after an update; the server version from `ctx.app.version`; a way to notice that the plugin did not load |
| `HostTexts` | `opencode`, `mini`, `run`, `session list/export/import/delete`, `stats`, `models`, `plugin`, `service`, `reload`, `upgrade` **(docs, live for some)** | the TUI and the one-shot run as different starts; a non-interactive refusal; a free tier that expires and a subscription that does not; the `CLAUDE.md` fallback **(live)** |

No port changes shape for OpenCode. It adds four things the ports must allow: a server-wide event stream that must be
filtered, hooks that are code in process, a permission effect in place of a hook reply, and a session store with no
files. The bridge fails closed for a guard and loses only text elsewhere, and the two writers merge one block each
beside the person's own setup.

### The bridge plugin

teamrig's hooks are programs that read a JSON event on stdin and print a reply. OpenCode has no per-event command: a
plugin is TypeScript inside the server. The bridge is one generated plugin directory, the config directory's
`plugins/teamrig/` or the project's `.opencode/plugins/teamrig/`, whose `index.ts` registers the hooks in `setup`.

The plugin is a shim. It holds no teamrig import, no dependency, no guard, no permission list, no path rule and no
budget: every decision is teamrig's, made by the hook launcher the other hosts run. On each event it does three
things: map the hook's input to a teamrig hook event, run the launcher with that event on stdin and read its reply,
and map the reply back to what the OpenCode hook returns. A new guard needs no change to the plugin.

- **Input to event.** `session.prompt` is `prompt`; `tool.execute.before` is `tool-start`; `tool.execute.after` is
  `tool-end` or `tool-failed` from its `status`; `permission.evaluate` is `permission-prompt`; the first
  `session.context` of a session is `session-start`; `experimental.idle` is `stop`. The first `session.context` of a
  child session (`parentID` set) is a helper start, not a session start: it carries the helper rules and never
  registers a second teamrig session. The session id and the directory are checked before the launcher runs, because
  the event stream is server-wide (blocker 4). The directory is matched through teamrig's own project lookup, the
  folder's `.teamrig.json` and its worktrees, not by string equality with the plugin's folder, so a session in a
  worktree or a subfolder stays guarded; on Windows the comparison ignores case and accepts either separator.
- **Reply to the host.** A `deny` is a throw in `tool.execute.before` or `effect: "deny"` with the message in
  `permission.evaluate`; `context` is appended to the system parts in `session.context`; a prompt edit replaces
  `prompt.text`; `toolOutput` replaces `result` in `tool.execute.after`; a title sets `result` in `session.title`.
- **How it starts the launcher.** By the absolute `node` path teamrig wrote at setup, never `process.execPath`:
  OpenCode ships its own runtime, so `process.execPath` can be the host rather than node. No shell, `windowsHide: true`
  and the launcher's own timeout (15 s for a guard, 5 s for the tool end), so no console window opens per hook. On a
  timeout the plugin itself ends the launcher's whole process tree, Windows having no process group kill by default,
  and then applies the failure rule below. If node moves (an nvm switch or an upgrade), every guard refuses: that is
  the right fail-closed result, but each refusal names the cause and the fix (run setup again), and the doctor flags
  the moved path. The default install is the config directory, one plugin for every project; a project install is the
  person's choice. Under WSL the plugin must sit on the Linux file system: in the read, a root under `/mnt/c` took
  about 8.5 s per launcher start against 0.37 s on ext4.

**Already started.** The bridge keeps the started state in the plugin's memory, keyed by session id. When the shared
server restarts mid-session, the first `session.context` runs again and pushes the start text a second time, which is
harmless, but the register start must not run twice: it is keyed by the session id in teamrig's own files, so the
second call finds the session already started.

**When the launcher does not answer.** A missing or moved node, a non-zero exit, a timeout, an empty or unparsable
reply, or an input shape the adapter does not know is one case, and the event decides what it means:

| Event | On a failed, empty or unreadable launcher reply |
| --- | --- |
| `tool.execute.before`, `permission.evaluate` | refuse: a throw, or `effect: "deny"` with the reason that teamrig's guard did not answer, so the call is refused |
| `session.prompt` | replace the prompt text with a short notice that teamrig could not check it and that the person should resend, and say plainly that the original text is lost from the session (fail closed; the edit is docs-only until its proof) |
| `session.context`, `tool.execute.after`, `session.title`, `experimental.idle` | let the turn go on and record the miss: a lost line, a lost redaction, a lost title or a lost check does not allow a call a guard would have refused, and refusing here would end a session for a missing helper |

A guard that fails open is not a guard, so both hooks that can refuse a call refuse. The other hooks only add or
record text, and failing one closed would either take the session down (a context hook) or withhold a result the
person asked for, for a transient node failure, so their miss is recorded instead. `session.prompt` is the exception:
it fails closed because that hook is the secret check's only sight of what the person typed, and its reply is an
edit, not a refusal. A lost redaction in `tool.execute.after` leaves the same exposure as a failed post-tool hook on
the other hosts, and the read guard is the one that must hold.

**When the plugin itself does not load.** OpenCode has no trust step, so nothing warns the person that teamrig's plugin
is missing. `setup` writes a stamp with the plugin version and the server version (`ctx.app.version`); the
adapter's doctor and `teamrig start` compare the stamp to the running server, and a session that never registers is
the second signal. Until that check is built, a lost plugin is silent, and the install rows stay `partial`.

**The person's other plugins.** teamrig's directory is its own; it never edits another plugin's folder or the config's
other entries. Whether a plugin registered later can rewrite a tool's input after `tool.execute.before` has judged it
is not yet read. If it can, teamrig's guard would judge the first input and the host would run the second. The fix is
to guard on `permission.evaluate` as well, which sees the resource the host will use, and to keep `execute` denied
until a nested call is proved (blocker 3). The guards slice proves the order with a second plugin before any guard
row is claimed.

**Cost per tool call.** A cold `node` start, median of ten bare starts and five CLI starts, measured on 2026-12-13:
Windows (Node v24.18.0) 105 ms bare and 506 ms for the CLI entry a hook starts (`--version`); WSL2 Ubuntu 26.04
(Node 22.22.1, ext4) 34 ms and 371 ms. At about 0.5 s per launcher start on Windows, one tool call that met
`permission.evaluate`, `tool.execute.before` and `tool.execute.after` would cost about 1.5 s. The bridge therefore
gives each guard one hook, so a call starts the launcher at most once before it runs: `permission.evaluate` for the
actions it sees, `tool.execute.before` only for what it does not see (the nested Code Mode calls), and
`tool.execute.after` only when redaction or the missing-command hint needs it. That is the same order as Claude
Code's per-event hooks, and it is why the bridge runs on the few events that can change a decision, not on every
model call:

- **session start**: the first `session.context` of a session, once per session, never again on a later call;
- **prompt**: once per admitted prompt;
- **tool before**: once per tool call, on one of the two guard hooks above;
- **tool after**: only for redaction or the missing-command hint;
- **idle**: once per turn end;
- **nothing per model call**: `session.context` on later calls is read and dropped in process, and `session.title`,
  `session.compaction` and `session.fork` are not bridged unless a slice needs them.

The numbers are a lower bound: the launcher loads teamrig's own code after the node start, and slice 2 measures the
real cost per tool call on both OSes with the plugin in place.

### The writers and the person's setup

Two writers touch the person's own files: the plugin writer and the permissions writer. Each merges one block and
keeps everything it did not write.

- **The plugin.** One directory, the config directory's `plugins/teamrig/` by default, or the project's
  `.opencode/plugins/teamrig/` as the person's choice. A reinstall rewrites that directory only, and keeps the
  person's other plugin folders and the config's other `plugins` entries in their order. A config entry for teamrig
  is added once, never duplicated; one the person removed is put back only by an explicit install, with the path it
  writes named in the notice. If the person's own plugin already uses the `teamrig` id, the writer refuses and says
  so rather than overwrite it.
- **The permissions.** The writer changes the allow rules only. It merges teamrig's rules for its own commands and the
  granted routes into the person's list, keeps every other rule in its order and every other setting as it was, and
  backs the file up before a write that changes it. The deny lines are the person's: the doctor reads them, names a
  missing one and where it goes, and never writes it. The OpenCode adapter gives its deny lines and the places they
  are read from through the same host port, so doctor and `check` name OpenCode's missing lines the way they do for
  the other hosts. Because the last match wins, an OpenCode deny line holds only where nothing that loads later
  re-allows it: the doctor tells the person to put the deny block in the scope that loads last, after their own rules,
  and counts a line as missing when a later rule overrides it. A teamrig allow written after a person's deny for the
  same action and resource would grant what the person denied, so that allow is left out and the notice says why. A
  file it cannot rewrite as text, comments and all, is left untouched with a notice.
- **The merged result has a check.** The doctor reads the whole list after a write, including the global and agent
  rules that load after the project's, and names any agent or global rule that loads later and re-allows a denied
  resource. The runtime hook is the guard; the person's own deny rules are a second lock where they exist, and a
  later allow that overrides one is reported, not hidden.

The specs are one per case: the person's plugin stays, the person's rules stay, a second install changes nothing, a
config with comments keeps them, a config the writer cannot read is untouched, an allow after a person's deny is left
out, a deny line a later rule overrides counts as missing, and a rule that overrides a deny is reported.

### Transcripts and usage: no SQLite reading

teamrig does not read `opencode.db`, and needs no new package for a transcript or for usage.

A session's transcript comes from `opencode session export <id>`, which prints JSON with `info` (`id`, `model`,
`cost`, `tokens`, `outcome`, `time`, `location`) and `messages` (`agent`, `model`, `content`, `cost`, `tokens`).
`session list --format json` gives the ids, titles, times and directory, and the server's API serves the same shapes
under `/api` **(live)**. Usage comes from `session.step.ended` and `session.usage.updated` on the event stream, and
from the same `tokens` and `cost` fields in the export. All of this is the CLI and API the person already has, so the
reader is a CLI call or an HTTP request, not a database driver.

Why not the file: the database is one SQLite file the server writes while it runs, its schema is not documented, and
it changes between builds. Reading it would add a package, take locks against the running server, and turn an
internal format into a contract. The export and the events are the supported forms.

What would change this: if the export stopped carrying the messages or the per-call tokens and cost, or a field
teamrig needs, such as a tool call's full result, existed only in the database, the adapter would ask for a server
route first. Only a documented, versioned schema would justify reading the file, and that would be a port change with
its own proof, not a quiet read.

## Budget, context and the other values a host supplies

The layer-2 design keeps each rule in core and takes its numbers from the host's adapter. OpenCode's are:

- **Budget pool.** One pool per provider and account, not per CLI: a Claude model run through OpenCode spends the
  provider's plan, and an OpenCode Go subscription is its own pool. There is no quota API and `opencode stats` has no
  plan reading **(live)**, so a pool with no reading shows W with no pace line.
- **Week reading.** None. `opencode stats` totals sessions, prompts, steps, tokens, cost and tools for a range
  **(live)**. The experimental `usage/limits` route returned no reading **(live)**. The week and five-hour windows of
  Claude Code have no OpenCode parallel.
- **Weights and helper weight.** Fitted on OpenCode from its own steps. Child sessions carry their own cost and
  tokens **(live)**, so the helper share has a source.
- **Models, effort and defaults.** `provider/model#variant`; `--model` and `--agent` pick them at launch; a config or
  agent can set a default **(docs)**. There is no separate effort flag: the model variant is the effort. The adapter
  pins no model at first.
- **Starting fresh.** A new process with `--session` is the reliable fresh start; `/clear` and compaction belong to
  the TUI **(docs)**. The context hook can push the handover at the first model call, and `session.compaction` can
  supply a summary but cannot hold the host's compaction **(live, docs)**.
- **What a wake costs.** A prompt submitted through the server API starts a turn like a typed one; the cost is the
  turn's, read from the step events **(live for steps, docs for the wake)**. The prompt cache lifetime is the
  provider's, not the host's.
- **Memory per tab.** Sessions share one server process; a plugin can read the server's memory, not a tab's
  **(docs)**. Whether the host ends a session for memory is not documented.
- **Size of the start text.** No cap is stated for `instructions` or a pushed system part **(docs)**. The context
  hook sees the whole system prompt and its source list **(live)**, and the context usage route reports the measured
  size and the window **(live)**, so the adapter can measure what it adds.
- **Errors.** `opencode run` exits 1 on a prompt hook's 500 and on a model error, and 0 on a denied tool **(live)**.
  `session.retry` runs on a retry **(docs)**; `session.execution.failed` is the event, and the export carries
  `outcome` **(live)**. The error kinds are read from the HTTP response or the error text, not from a host field.
- **Host version.** 2.5.1 is the live build; `ctx.app.version` and `opencode --version` name it **(live)**. The
  adapter refuses a build older than 2.5.1 with a notice naming the version found. The package updates with `opencode
  upgrade`, and a shared server can outlive a client, so the adapter records the server version its proofs ran on and
  repeats the fired-guard check when it changes.

## The blockers

Each is as read here, and is confirmed or cleared by its live proof before code rests on it.

1. **A prompt cannot be refused with a reason.** `session.prompt` can edit the text, but a throw is HTTP 500 and exit
   1, and the person sees a host error **(live)**. Fix: redact a secret in the hook and refuse the prompt's work at
   the first tool or context call, with a teamrig reason; never throw for an ordinary refusal.
2. **A shell write is not an edit and bypasses a file guard.** A permission deny on `edit` blocks the `write` tool,
   and the model then writes the same file through the shell; when the prompt allowed the shell, it wrote the denied
   file with a shell redirection **(live)**. Fix: the shell guard must cover writes, or the file guards fail open.
   Reuse the core's shell-command guard, the same one Claude Code's `Bash` and `PowerShell` lines meet, rather than
   add an OpenCode-only scanner, and add an OpenCode fixture for a write by redirection. If the core does not yet
   cover a redirection to a guarded file, that is its own core issue, apart from the adapter.
3. **Code Mode nested calls reach the tool hook, not the permission hook for a plugin tool.** A nested `search` and
   `opencode.models` call reached `tool.execute.before`, but `permission.evaluate` did not fire for the plugin tool
   **(live)**; the docs say nested built-in and MCP tools still enforce their own permissions **(docs)**. The
   catalog is per agent. Fix: deny `execute` with resource `*`, which removes Code Mode and lists the tools directly
   **(live)**, with a setup notice that says denying it changes how the person's agent works and why, or throw on the
   catalog tool in `tool.execute.before`; a guard that fails open here is not a guard.
4. **The event stream is server-wide, the hooks are not.** A project plugin received `session.*` events for sessions
   at other directories, while its hooks did not run for them **(live)**. Fix: filter every event on the session id
   and the directory through teamrig's own project lookup, and never wake or meter a session the bridge did not open.
   A test with a session outside the project is part of the bridge's proof.
5. **The stop hook is experimental and does not cover every turn.** `experimental.idle` runs when the session
   finishes model work with no pending input, and a synthetic message admitted there runs in the same execution
   **(live)**; it does not run after a failure or interruption **(docs)**. Fix: run the checks in `experimental.idle`
   inside a hard loop count, and keep a post-turn check for a failed or interrupted turn; a host change to the
   experimental hook flags the turn-end rows back to `partial` through the version-change re-check; a stop that must
   block on every outcome stays on Claude Code.
6. **Sessions and usage are one database.** There are no per-session transcript files; `session.export` and the
   events are the readable forms **(live)**. Fix: a reader over the export or the API, with an unknown message shape
   refused loudly rather than read as zero.

## What OpenCode cannot carry

Each is named on an OpenCode host, never silently off:

- The status-line command and its week and five-hour readings.
- A stable stop hook on every outcome: `experimental.idle` can continue a successful turn, but it is experimental and
  does not run after a failure or interruption.
- A review of a privileged command typed outside the model's reach, so `teamrig exec` stays refused.
- Holding a compaction until the handover is written.
- A session-end event: `session.ended` exists in the binary but did not fire on a normal `run`; the process or the
  API is the route.
- The mod: in-tab `/teamrig`, bands, toasts, a mid-turn refresh. A TUI plugin is a nearest route, docs-only.
- Transcript files. The export is the readable form.

## One team on several hosts

The register, inbox, rules and week plan are files and a CLI, so one team may hold Claude Code, Codex, Antigravity and
OpenCode sessions. Each session spends its own host's budget pool, and pools are never added: a hold on one never
stops another's sessions. OpenCode has no week or five-hour reading, so its sessions show spend against a pool with no
pace line. Moving a session to another host starts a new conversation, since transcripts and session ids do not move
between CLIs.

A wake is the uneven part here too. OpenCode's server can submit a prompt to a session through its API, which is a
real wake route if it holds from outside a plugin. Until the proof, a line to an OpenCode session waits for that
session's next turn, and teamrig says so when the line is sent.

## The port, in slices

Each slice is its own pull request, after the host-port slice it stands on. Sizes are estimates of changed non-test
lines: S under 200, M 200 to 600, L over 600.

| # | Slice | Holds | Stands on | Size |
| --- | --- | --- | --- | --- |
| 1 | The study, this pull request | the live read on Windows and Linux; the recording plugin and the clean-config runs; this page | nothing | M |
| 2 | The manifest, the bridge plugin and the rules | every registry row answered, `partial` at most; the raw hook payloads, the refusals, the subagent proof, the export and the plugin places kept as fixtures, with no personal paths, under the adapter's test folder or `docs/proofs/opencode/`; a generated OpenCode plugin that is a shim only, with the launcher failure rules, the whole-process-tree kill on a timeout, the load stamp and the moved-node refusal text; the plugin writer's merge beside the person's own plugins; session start and inbox delivery at `session.context`, a child session's first `session.context` as a helper start, and the started state across a server restart; the prompt fail-closed edit that tells the person to resend; the session and directory filter through teamrig's own project lookup (blocker 4); the real cost per tool call on Windows and Linux; a fake OpenCode host whose session start registers the session, which fails on today's code | hook parse and reply | M |
| 3 | Guards, behind a security review | the tool-call mapping, the permission writer and its doctor, the deny and throw routes (blocker 1), the shell write guard (blocker 2) on the core's shell-command guard with an OpenCode fixture, `execute` denied (blocker 3) with the setup notice that says so and why, the launcher's no `--auto` rule, the hard bound on the `experimental.idle` loop, the plugin order proof with a second plugin, the helper gate, `teamrig exec` refused, a home folder with a space, no console window per hook; a fake host whose guarded call is refused | tool-call shape, permissions | L |
| 4 | Identity, sessions and transcripts | the id read from `OPENCODE_SESSION_ID`, launch and resume, the launcher never passing `--auto`, the process finder, the export reader over the CLI or the API and no database driver (blocker 6), one-shot runs and their exit codes | session launcher, transcript reader | M |
| 5 | Usage and the week | per-call usage and W, the helper share, the pool per provider, the "no week reading" notice; a pool with no pace line | transcripts, usage | M |
| 6 | Install and setup | the OpenCode plugin package or directory, the path launcher, team skills, agent types converted, and the `AGENTS.md`/`CLAUDE.md` and `instructions` fallback | plugin, paths and context files | M |
| 7 | Wakes and errors | a prompt submitted through the server API, bounded resends on a retry, the error kinds; a wake proved from outside a plugin | sessions, launcher | M |
| 8 | TUI, status and docs | a footer slot if the TUI read supports it, tab status as a nearest route, the OpenCode column of the parity page and the setup guide | status line, docs | M |

Slice 1 is this page: it turns "as documented" into the record the other slices test against. The order is the one
agreed on #3367, guards first: slice 2 (the manifest, the bridge and the rules), then slice 3 (the guards) once the
maintainer's security review clears it. The install and setup slice (6) follows the guards instead of running beside
them, because a team should not run on OpenCode while a guard is known to fail open.

### Open points for this review

These are still open, listed once with where each is settled or proved. A row that stands on one stays `partial` or
`unsupported` until the proof lands.

| Point | What is open | Settled or proved in |
| --- | --- | --- |
| The bridge's cost and events | the measured cold start per tool call, the one hook each guard takes, and the final event list: session start, prompt, tool before, tool after only for redaction or the failure hint, idle, never per model call | this review fixes the shape; slice 2 measures the real cost with the plugin in place |
| The shared event stream | every event needs a session id and a directory filter through teamrig's own project lookup, and the filter is not built | this review fixes the shape; slice 2 builds and proves it |
| Code Mode | `execute` stays denied with resource `*` until a nested call to a guarded catalog tool is proved to reach the guard, and the setup notice says how that changes the agent | this review fixes the shape; slice 3 proves the nested call |
| The Linux re-runs | proofs 5, 7 and 13 are proved on Windows 2.5.1 only | this pull request if the free quota allows, otherwise they stay marked open at merge |
| A home folder with a space | proof 13 covers a project path with a space only | slice 2 |
| Plugin order | whether a plugin registered later can rewrite a tool's input after `tool.execute.before` judged it | slice 3, with a second plugin |
| A plugin that fails to load | the load stamp and a session that never registers are the two signals, and neither is built | slice 2 |

## Proofs on a live OpenCode host

Before a feature is claimed for OpenCode, a live run on OpenCode 2.5.1 shows it, on Windows and on Linux. Each run
uses `OPENCODE_CONFIG_DIR`, a throwaway data directory and, except the isolation proof, `--standalone`, so the
person's own plugins and the shared server are out of it. The probe's own project is a throwaway git repository whose
remote is a local bare folder.
The runs used OpenCode 2.5.1 on native Windows with Node v24.18.0 and PowerShell, and in WSL2 Ubuntu 26.04 with Node
22.22.1 and `/bin/bash`. The model was `opencode/nemotron-3.5-lightning-free`, whose free quota ran out near the end
of the Linux read; the proofs that still needed a model after that are marked with the OS that has them.

1. `OPENCODE_CONFIG_DIR` and `XDG_DATA_HOME`/`XDG_STATE_HOME`/`XDG_CACHE_HOME` move every path; `opencode debug
   paths` shows them; `OPENCODE_CONFIG_DIR` wins over `XDG_CONFIG_HOME`. **(live, Windows and Linux)**
2. A plugin under `.opencode/plugins/<dir>/index.ts` loads with no config entry; a plugin under
   `<config>/plugins/<dir>/index.ts` loads with no `opencode.json`; a config `plugins: ["./dir"]` loads, and the
   singular `plugin` key loads too. **(live, Windows and Linux)**
3. With `OPENCODE`, `OPENCODE_SESSION_ID`, `OPENCODE_TERMINAL`, `AGENT` and `AI_AGENT` stripped, a `run` shell got
   `OPENCODE=1`, `OPENCODE_SESSION_ID` matching the session id on `tool.execute.before`, `OPENCODE_TERMINAL=1`,
   `AGENT=1` and `AI_AGENT=opencode`; the shell tool's description names `OPENCODE_SESSION_ID`
   **(live, Windows and Linux)**. `shell.create.before`'s `env` had only `OPENCODE_TERMINAL=1`, so the hook cannot
   read the id there, but the shell itself has it. A probe launched from inside an OpenCode session inherits that
   session's variables, so they were stripped before every run.
4. A guard refuses a harmless write through `permission.evaluate` with a message the model reads, and the exit stays
   0; a throw in `tool.execute.before` blocks the same write; when the prompt allowed the shell, the model wrote the
   denied file with a shell redirection, so the shell guard is the one that must hold. **(live, Windows and Linux)**
5. A prompt hook's throw is HTTP 500 and exit 1 **(live, Windows and Linux)**; a permission that resolves to `ask`
   is auto-rejected in `run` with a clear message and exit 0 **(live, Windows)**.
6. A shell `git push` to the local bare remote is denied on `permission.evaluate` with a `permission.rejected`
   message, the remote stays empty, and the exit is 0. **(live, Windows and Linux)**
7. Hooks fire inside a subagent: a child session with `parentID` and agent `probe-helper` met both
   `permission.evaluate` and `tool.execute.before`, and its write was refused; when the prompt allowed the shell, the
   child wrote through it. **(live, Windows)**
8. A nested Code Mode `search` and `opencode.models` call reached `tool.execute.before`; a `permission.evaluate` hook
   did not fire for the plugin tool; denying `execute` with resource `*` removed Code Mode and listed its tools
   directly. **(live, Windows and Linux)**
9. A project plugin's `ctx.event.subscribe` sees events for a session at another directory on the same server, and
   its hooks do not run for it. **(live, Windows and Linux)**
10. `AGENTS.md` and a lone `CLAUDE.md` both reach the model as instruction parts. **(live, Windows and Linux)**
11. A project skill is listed in `<available_skills>`, and `.opencode/agents/*.md` creates a subagent id.
    **(skills live, Windows and Linux; an agent used as a subagent, Windows)**
12. `run --continue` resumes the same session id with its context; `run --format json` streams typed events;
    `session list` and `session export` give the id, title, times, outcome, cost, tokens and messages.
    **(live, Windows and Linux)**
13. A path with spaces works for the plugin, the shell cwd, `read` and `write` on Windows; the shell is
    `powershell.EXE`; on Linux it is `/bin/bash`. **(live, Windows; Linux shell live)**
14. `experimental.idle` fired after a successful turn, a synthetic message admitted there ran in the same execution,
    and the hook fired again before the run ended; the run's last event was `session.execution.succeeded`, with no
    `session.ended` **(live, Windows and Linux)**.
15. `POST /api/session/<id>/compact` queues a compaction, and the `session.compaction` hook fires with the model, the
    system parts and the messages; the host cannot hold the compaction. **(live, Windows; the hook fired on Linux
    while the model was out of quota)**
16. The TUI slots and the status line: only the docs were read; the TUI and the status slot remain unproved.
    **(docs)**
17. A prompt edit in `session.prompt` redacts before admission, and a result replacement in `tool.execute.after`
    keeps the answer's shape: docs only, not yet live. **(docs)**
18. A wake through the server API from outside a plugin is not yet proved **(docs)**.
19. A cold `node` start takes a median of 105 ms on native Windows and 34 ms in WSL2; the CLI entry a hook loads takes
    506 ms and 371 ms. A plugin root under `/mnt/c` took about 8.5 s per launcher start against 0.37 s on ext4.
    **(live, Windows and Linux, 2026-12-13)**
20. The Linux re-runs of proofs 5, 7 and 13, a home folder with a space, the load stamp when the plugin does not
    load, and the order of two plugins' tool hooks are not yet read **(open; slice 2 for the load stamp and the home,
    slice 3 for the order, the three re-runs before their rows are claimed on Linux)**.

## Sources

Official, under `https://opencode.ai/docs/`: `index`, `cli`, `config`, `permissions`, `instructions`, `skills`,
`agents`, `tools`, `plugins`, `policies`, `models`, `compaction`, `warming`, `migrate-v1`, `build/api`,
`build/client`, `build/plugins`, `build/plugins/server`, `build/plugins/cli`, and `build/plugins/migrate-v1`. The
server page's hooks section supplied the hook signatures and the TUI page the slot names. The `experimental.idle`
hook and its synthetic-input route are also in the plugin source and README at
`https://github.com/anomalyco/opencode/tree/dev/packages/plugin`. The plugin places, the permission actions, the
export shape and the context usage and usage limits routes were also read from the 2.5.1 server's OpenAPI document
(`GET /openapi.json`).

Each of these is the V2 page. The docs site carries no per-page version number, so the version is the one the package
was at on the day it was read, 2.5.1; the V1 pages were not used, and the live reads name their own version.

Live reads: OpenCode **2.5.1** on native Windows (Node v24.18.0, `@opencode/cli` installed under the nvm4w Node) and
in WSL2 Ubuntu 26.04 (Node 22.22.1), on a clean config and a throwaway project, on 2026-12-12 and 2026-12-13. The
probe project, its recording plugin, the clean config and data folders, and the raw logs are
throwaway files outside the repository; nothing from a personal session is kept in this page.
