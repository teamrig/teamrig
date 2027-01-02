# Hooks and permissions

The plugin's `hooks/hooks.json` registers thirty-one Claude Code hooks, one row each below however many events a hook runs on, and one mod ([the /teamrig command](#the-mod-the-teamrig-command), [the refresh's /clear](#the-mod-the-refreshs-clear), [the reload after an install](#the-mod-the-reload-after-an-install), [the wake on urgent work](#the-mod-the-wake-on-urgent-work), [the update notice](#the-mod-the-update-notice)). Each runs
`node <plugin>/dist/cli/main.js hook <name>` with a 60 second timeout (`hook refresh-wake` 90, the `SessionEnd` hooks 15), so a hook still finishes on a slow or overloaded machine; the `PreToolUse` guards that can refuse a call run `node <plugin>/dist/cli/guard-main.js hook <name>`, those of one tool call together as `hook guards <name> ...` in one process, with the allows and the picker guard of a shell line (one run on a shell line, not four), which blocks the call when the guard [cannot answer](#a-guard-that-cannot-answer). The `PostToolUse` hooks of one tool call run together too, as `hook after <name> ...` in one `main.js` process (one run after a shell line, not three), each answering as it does alone; `hook tool-end` stays its own process on every call. While a [teamrig serve](commands.md#teamrig-serve) runs, both scripts first ask it to run a guard, an allow, an `after` set, `tool-end` or `tab-status` with its modules already loaded, and run the hook themselves, as before, when it is not running or does not answer, signed, within 3.5 seconds; a hook that changes a session's state once, or a line with `--host-event`, always runs in its own process. A hook waiting on a file lock another tab holds gives up 12 seconds into its run (a guard 9, `hook refresh-wake` 87, `hook tool-end` 2), even under a longer `lock.waitMs`, so it still answers. Outside a project tied to a team (no `$TEAMRIG_TEAM` and no `.teamrig.json`)
they all stay silent, but `hook restore-track` and `hook tool-end` still record the session ([the restore tracker](#every-session-the-restore-tracker)) and `hook missing-cli` still answers a shell that [no longer finds the bare command](#after-a-shell-call-the-cli-by-its-path).
Each hook line names the host it runs in with `--host <id>` after the hook's name (`hook stop --host claude-code`), so a team mixing hosts loads each session's own ports. A host whose hook JSON does not name its event (Antigravity's) also passes `--host-event <Event>`, as in `hook stop --host antigravity-cli --host-event Stop`. The `Flags: none.` lines below count neither: every command takes `--host`, and `--host-event` is the host's, not the hook's.
When the team's `hosts` does not list the host a hook line names (a team made after `setup hooks`, or a second team on the machine), `hook session-start` says so once in the host's reply, naming the `hosts` line to add before a new session; the other hooks end cleanly and write nothing, and the guards still refuse, run alone or together as `hook guards`, so every tool call stays blocked until the team lists the host.

| Claude Code event | teamrig hook | What it does |
| --- | --- | --- |
| `SessionStart` (startup, resume, `/clear`, compact) | `hook session-start` | Injects the team rules and who you are (and, where the AI CLI's transcript tells it, the restriction a resumed session's last turn ran under), starts the team's `issue watch` when none runs, and records the session's Claude Code process (`state/sessions/<id>.json`); while the session runs in another Claude Code it keeps that record and tells this second one, and the user, to stop; a Claude Code of the same conversation is no second one and gets no stop: one the session started, a forked worker (`--fork-session --resume` of the recorded session or transcript, where a `/clear` may run) and the background job the tab handed its conversation to (`/bg`, `claude --bg`) |
| `SubagentStart` (each helper) | `hook subagent-start` | Gives the helper the team rules and whose helper it is ([A helper's start](#a-helpers-start)) |
| `SessionStart` (`/clear`), in the background | `hook refresh-wake` | Wakes a session that `/clear` started from its context refresh, so it carries on without a prompt |
| `UserPromptSubmit` (each prompt) | `hook inbox-reminder` | Stops a prompt that holds a secret and cleans it out of Claude Code's prompt history ([Each prompt](#each-prompt)); cancels a waiting automatic restart; shows new inbox lines; shows a leader the [register changes in its tree](#each-prompt-the-leader-digest) since its last prompt; binds a tab started by hand by its title; records a Claude Code rename; tells the model when its budget holds it |
| `PreToolUse` on `Bash` and `PowerShell` | `hook push-guard` | Refuses a push to a protected branch with the route to take, unless `pushGuard.pushToProtected` clears it; refuses a force-push or delete of one, and a git command run without the repository's hooks ([the commit guard](#before-a-shell-command-the-commit-guard)) or with its own connection or credential-helper settings, or where git lists a credential helper after teamrig's own for the same remote ([how git connects](#before-a-shell-command-how-git-connects)) |
| `PreToolUse` on `Bash` and `PowerShell` | `hook package-guard` | Refuses a package runner that would fetch and run a package outside the project's lockfile, an install of a version the registry does not vouch for or whose license the team does not allow, an `npx --no <bin>` that hands the bin's flag to npm, and an install that would rewrite a `node_modules` linked to another checkout's ([the package guard](#before-a-shell-command-the-package-guard)) |
| `PreToolUse` on `Bash`, `PowerShell`, `Read`, `Grep`, `Write`, `Edit`, `MultiEdit` and `NotebookEdit` | `hook secret-guard` | Refuses a call that would print a secret file, a secret variable, the whole environment, a Kubernetes secret's data or a dump command's output into the conversation, or whose command line or written text holds a secret ([the secret guard](#before-a-shell-command-or-a-read-the-secret-guard)) |
| `PreToolUse` on `Bash` and `PowerShell` | `hook db-write-guard` | Refuses a line that writes to a database by hand (a built-in SQL client, a database program or Node client module the team names, a data script the team names run with its apply flag), naming the counts or preview to show the owner first, unless `dbWriteGuard.writes` is `allow` ([the db-write guard](#before-a-shell-command-the-db-write-guard)) |
| `PostToolUse` on `Bash`, `PowerShell`, `Read`, `Grep` and every MCP tool (`mcp__.*`) | `hook secret-redact` | Replaces each secret a call's result holds before Claude and the transcript see it, and tells the session which kinds it held and the task it filed to rotate each ([the secret redactor](#after-a-tool-call-the-secret-redactor)) |
| `PreToolUse` on `Bash` and `PowerShell` | `hook exec-guard` | Refuses a privileged command's review run as another session or the owner, any `exec` call through a client that is no install of the plugin, or one changed after its build, every `owner note` or `owner next`, which act as the owner, a settings writer's `--yes` write, which changes a permission, every `key add` or `key remove`, which only the person runs, every `hook` command, which takes its tab from its stdin, a bound tab's `start` or `inbox read` as another session, a line that changes `$CLAUDECODE`, a shell fed its commands from a pipe, a raw `gh` write on one of the team's repositories, a raw read on one of their owners, and a raw `git worktree remove`, names `teamrig worktree add` beside a raw `git worktree add`, and, with `publicText.enabled` on, warns when a raw write to the code host sends private text to a public repository ([the exec guard](#before-a-shell-command-the-exec-guard)) |
| `PreToolUse` on `Bash`, `PowerShell`, `Write`, `Edit`, `MultiEdit` and `NotebookEdit` | `hook pass-record-guard` | Refuses a session's own write of a tree's pass record, the proof that lets a push or a merge skip the checks the tree passed ([the pass-record guard](#before-a-write-or-a-shell-command-the-pass-record-guard)), a file tool's write of the delivery queue's own files or in a team's chat folder ([the delivery guard](#before-a-file-write-the-delivery-guard)), and a file tool's write of a handover not the session's own ([the handover guard](#before-a-file-write-the-handover-guard)) |
| `PreToolUse` on `Bash`, `PowerShell`, `Write`, `Edit`, `MultiEdit` and `NotebookEdit` | `hook install-guard` | Refuses a session's own write of teamrig's install in the kit home or a host's hook files, which every guard runs from, or of teamrig's skills copied into a host's skills folder ([the install guard](#before-a-write-or-a-shell-command-the-install-guard)) |
| `PreToolUse` on `Bash`, `PowerShell`, `Write`, `Edit`, `MultiEdit` and `NotebookEdit` | `hook service-role-guard` | Refuses a session's `teamrig roles grant` or `revoke` (the owner runs it from their own terminal), and refuses a session's own write of `serviceRoles` in the team config, of a team's exec audit log or of its terminal host copies, and a shell line on a team's chat folder ([the service-role guard](#before-a-write-or-a-shell-command-the-service-role-guard)) |
| `PreToolUse` on `Bash` and `PowerShell` | `hook readonly-allow` | With `readonlyShell.enabled`, lets a line whose every command provably only reads run without a permission prompt ([the read-only allow](#before-a-shell-command-the-read-only-allow)) |
| `PreToolUse` on `Bash` | `hook route-allow` | With `prompts.hookAsks: refuse` (the default) and `prompts.routeAllow` on, lets a line that runs one of the session's own jobs (`teamrig merge`, `deploy`, `exec request`, `worktree remove`, `pr approve` or `pr merge` at the head your leader approved, a teamrig command that only reads, a `git commit` with its hooks), alone or piped into one read-only filter, run with no permission check, once every teamrig guard passed it ([No teamrig hook asks a person](#no-teamrig-hook-asks-a-person)); with `prompts.routeAllow` on, whatever asks say, lets a service role's holder run the role's `teamrig issue close` or `issue migrate --yes` from its own tab, up to a daily cap, or a queued ship or merge of its own task branch with the team's ship tool ([the service-role allow](#before-a-shell-command-the-service-role-allow)) |
| `PreToolUse` on `Bash` and `PowerShell` | `hook sandbox-writer` | In a set only, after every other hook of the set answered and none refused: on a host that runs a rewritten call, for a session whose sandbox is `read-only` or `workspace-write`, runs the model's one plain `teamrig` line (a register or inbox command, its caller's own `--session` only; for a lead also `team create` of a sub-team under its own team, which pins the lead's own restriction on it, `hire` and `open` of one session, refused when it would start looser than the lead ([teamrig result](commands.md#teamrig-result)), `retire`, and `rules write` of its own team's `rules.md`) outside the sandbox as the session the hook proved, keeps what it printed under the call's id, and rewrites the call to `teamrig result <id>`, which only reads it; in a tab bound to no team it takes only `team create <new team>` with no `--parent`, `--project`, `--session` or `--team`, and binds the tab as the new team's lead once the team is made; any other `teamrig` line, or a call with no id, is refused, and a line that runs no `teamrig`, or one that only prints its help or version (`teamrig version`, `teamrig help`, `teamrig <command> --help`), passes and runs in the sandbox as typed, in a bound tab or not |
| `PreToolUse` on `AskUserQuestion` and `Bash` | `hook picker-guard` | With `pickerGuard.enabled` (on unless a team sets it false), refuses the question picker to every session and helper, to the lead in and outside the owner's daily meeting, to a sub-team's lead, and to a session in its own meeting with the owner, with the reason to decide it if it is the session's own, else record it on its task and go on, and a session's Bash `cd` compound Claude Code would hold on a permission prompt, quoting its form to rerun, or saying to drop the `cd` when it has none ([the picker guard](#before-a-question-the-picker-guard)) |
| `PermissionRequest` | `hook prompt-refuse` | With `prompts.hookAsks: refuse` (the default), answers each permission prompt Claude Code is about to raise but the question picker's and plan mode's exit, per case: a line that runs a sanctioned route or provably only reads runs, a line with a rerun form is refused quoting it, anything else is refused with the reason to record the step for the owner and go on, and a teamrig command's refusal also names the route form or synced allow rule it takes ([No teamrig hook asks a person](#no-teamrig-hook-asks-a-person)) |
| `PreToolUse` on `SendMessage` | `hook cold-send` | Holds once a message that would wake an idle session cold; with `open.idle.mode` on, turns a message to a session teamrig closed into its urgent line; during the daily meeting, holds every message to the lead but a CRITICAL one, and during a booked or on-the-spot meeting every message to the session met |
| `PostToolUse` on `SendMessage` | `hook failed-send` | After a send that was not delivered, hands the model [the inbox line to write instead](#after-a-failed-send-the-inbox-line) |
| `PostToolUse` and `PostToolUseFailure` on `Bash` and `PowerShell`, in a team or not | `hook missing-cli` | After a shell call that did not find the bare `teamrig` command, hands the model [the CLI's path to run instead](#after-a-shell-call-the-cli-by-its-path) |
| `PostToolUse` on `SendMessage` | `hook route-reminder` | After a delivered send that skipped a sub-lead below the sender, hands the model [the sub-lead to route such work via](#after-a-send-past-a-sub-lead-the-route-reminder) |
| `PostToolUse` on reads, edits and shell calls | `hook loop-nudge` | Asks the model once to batch when a turn makes [single-step calls in a row](#after-a-tool-call-the-loop-nudge) |
| `PreToolUse` on `Agent` and `Task` | `hook helper-gate` | Restates rule 8's helper default at each helper launch; refuses one while its budget holds it or in quiet hours, [as the team set](#the-daily-budget-warnings-and-the-helper-gate) |
| The mod, while a tab is idle | `hook wake-check`, `hook wake-dropped` | Wakes the tab's session when unblocked urgent work is handed to it, [batched, with its cost shown](#the-mod-the-wake-on-urgent-work), and runs the team's [idle pass](#the-idle-pass), at most once a minute |
| The mod, while a tab is in a turn and its asks folder changed | `hook wake-lines` | Hands the lines of wake asks posted during the turn to the main loop's next tool result, or as a prompt at the turn's end, so they do not wait on the tool-end hook (#2768) |
| The mod, when one of its hands' ticks throws or stays unsettled past its limit | `hook hand-trace` | Logs that hand to `<team>/state/hand-trace.jsonl`, each hand and kind at most once per 10 minutes, so a hand that stopped answering shows in teamrig's own logs (#920) |
| The mod, every 30 s in each tab | `hook meeting-due` | Sends a scheduled meeting's notices before, at and past its time (OS notification, tab toast, a missed one to the lead), from one tab of the team ([a scheduled meeting's notification](#the-mod-a-scheduled-meetings-notification)) |
| The mod, in each tab once the tab asks change (10 s while asks show) | `hook needs-you`, `hook needs-you-focus` | Names another tab of the team that asks the user something (a permission prompt, a question, a decision line) in a toast and a band above the prompt, whose Focus brings that tab to the front ([the needs-you band](#the-mod-the-needs-you-band)) |
| The mod, every 15 s in each tab | `hook meeting-panel` | While the owner's daily meeting is open, shows its cards in a pane beside the chat of the team's lead that started it, and while a booked `M<n>` is started, its cards beside the chat of the session it meets, in sections (on the table, up next, decided), each with a one-line summary and a decided one with its decision ([the meeting's agenda panel](#the-mod-the-meetings-agenda-panel)) |
| The mod, a minute after a tab starts and every 10 minutes, and when an install changes `installed_plugins.json` | `hook update-check`, `hook update-dismiss`, `hook update-apply` | Tells, in a band above the prompt, of a newer teamrig or teamrig-pane than the one installed, and runs the band's Update or Dismiss ([the update notice](#the-mod-the-update-notice)) |
| `PreCompact` (a compaction Claude Code runs on its own) | `hook pre-compact` | While the session's handover is asked for or written, holds the compaction under `refresh.compactCeilingTokens`, and a tab's first one once for the refresh, where a managed mod keeps the plugin's mod from holding it ([the hold within a turn](#the-mod-the-refresh-within-a-turn)) |
| `Stop` (end of each turn) | `hook stop` | Sends the session back once to [a skill edit it dropped](#end-of-a-turn-or-a-helper-a-dropped-skill-edit), once to [a hand step typed into its reply](#end-of-a-turn-a-hand-step-typed-into-the-reply), and after a task is set waiting, once to [its other work](#end-of-a-turn-keep-working-while-a-task-waits); asks for a handover when a context refresh is due, then starts the automatic restart; writes [an `/effort` the user typed](#end-of-a-turn-a-typed-effort-becomes-the-launch-effort) to the session's `launch` entry; tells the user of another effort than `launch` asks, or of a model Claude Code switched to; shows the budget lines; names a verifying task whose verify-by day has come; in an AI CLI whose transcript tells the plan's use of the week, saves that reading as the session's snapshot, as `teamrig statusline` does from a status line; in an AI CLI whose transcript tells the restriction a session runs under (its approval, sandbox, network and profile), tells the user once for each restriction, never changing one; starts the team's `issue watch` hidden in the background when none runs; every 10 minutes for the whole team, tells the lead of [a tab that runs without its hooks](#end-of-a-turn-hookless-tabs); with tab status on, sets the tab's ready circle, or the decision circle after a turn that asks the user to decide |
| `SubagentStop` (a helper about to hand back) | `hook subagent-stop` | Sends the helper back once to [a skill edit it dropped](#end-of-a-turn-or-a-helper-a-dropped-skill-edit) |
| `SessionEnd` (a tab closes) | `hook effort-writeback` | Writes [an `/effort` the user typed](#end-of-a-turn-a-typed-effort-becomes-the-launch-effort) with no turn after it to the session's `launch` entry |
| `SessionStart`, `UserPromptSubmit`, `Stop`, `StopFailure` and `SessionEnd`, in a team or not | `hook restore-track` | Records each Claude Code session on the machine, where it started and what it was doing, for the restore after a reboot ([the restore tracker](#every-session-the-restore-tracker)) |
| Every event but `Stop` and a tool call's end: session start and end, each prompt, `PreToolUse` on `AskUserQuestion` and `ExitPlanMode`, `PermissionRequest`, `Elicitation` and its result, a helper's start, `StopFailure`, `PreCompact`, `PostCompact` | `hook tab-status` | With `tabStatus.enabled`, puts a colored circle before the tab's title for what the session is doing ([tab status](#every-event-tab-status)) |
| Every tool call's end (`PostToolUse`, `PostToolUseFailure`), in a team or not | `hook tool-end` | Sets the tab's circle as `hook tab-status` does, and at most every 5 minutes records in [the restore tracker](#every-session-the-restore-tracker) that the session's hooks still run; in a team, shows a busy session its new inbox lines once an [urgent line](#urgent-lines) waits for it |

## Session start

The injected context holds:

1. **The core rules**: numbered rules starting `# Team rules (teamrig core)`, with the team's own values in
   them and the config key behind each value in `[brackets]`. A protected-branch list longer than 120 characters
   prints its first items and "and N more"; the push guard still uses the whole list. `teamrig rules --session <id>`
   prints the same text. The lead alone gets its own lines after them, starting `As the lead, also:`: bring the
   owner only verified results, decisions, owner-gate or business questions and incidents; enter each owner order
   it relays as a task in the same turn; plan from `plan` and `check`, never from memory; answer each approval wait
   on it with `approve` after the `approvals` skill's checklist; fix a team rule proven wrong, while a loosening goes
   to the owner; concede at once to a higher leader's call, and appeal, never blocking, to a leader above (the owner
   through the main lead) as an `Appeal: ...` task it owns; clear each HIRE flag by its action; plan by shippable slices, each ranked goal's next one owned,
   dated and with its live proof, at most `priorities.slicesPerSession` open per session (one more only while one waits
   on another session or the owner), none needing a new owner decision while `priorities.maxOwnerDecisions` wait in the
   tree, and other work waiting (incidents and `priorities.maintenanceClass` work aside), an open slice's waits answered
   first; while the budget is enabled, the week split: each plan sized in % of the week before the reset, then the
   main lead (`budget.accountLead`'s, else the root team's) splits the week among the account's root teams and each
   lead its part among its own and child teams, by what each plan ships and how its last held, each team with
   planned work at least `budget.shareFloorPct`% of a split. No other session pays for them.
2. **Who you are**. A known session, found from its last `inbox read` or its tab title rather than
   `$TEAMRIG_SESSION`:

   ```text
   You are the `web` session of team `shop` (name `shop-web`). $TEAMRIG_SESSION is not set here, so pass --session web to every `teamrig` task and inbox command. Message the lead as `shop-lead`.
   `teamrig who` prints the name to message any session by; message only those names.
   ```

   An unknown session:

   ```text
   No session is set ($TEAMRIG_SESSION): ask the user which session you are (`teamrig who` lists them) and pass --session <id> to every `teamrig` task and inbox command. Message the lead as `shop-lead`.
   ```

   When the lead's (or a sub-lead's) name is one Claude Code keeps for itself (`main`, `team-lead`, `user`,
   `system`), which `rename` refuses now but an older rename may hold, the line names the inbox instead of a message:
   ``Write to the lead with `teamrig inbox add --to lead --text "..."`: its name `team-lead` is a name Claude Code keeps for itself, so a message sent to it never reaches a session.``
3. **The tree of teams**, when the team has a parent or children: whom to escalate to, and for a lead with
   sub-teams, how to read and hand them tasks.
4. **Notes**: a config with problems or from a newer teamrig; a recorded rename; a tab bound by its title:
   ``This tab was bound to the `web` session from its Claude Code title; nothing was marked read.``, or, after a
   `/clear` in a tab whose title names no session, by the Claude Code process the session refreshed in (for 24 hours):
   ``This tab was bound to the `web` session: /clear kept the Claude Code process that session refreshed in; nothing was marked read.``
   A tab `$TEAMRIG_SESSION` names is bound the same way at every start, a `/clear` too, with no note, so the task pane
   keeps showing its session; only a failure gives a note, and the tab's first `inbox read` then binds it.
5. **The team's own `rules.md`**, when it exists. In a sub-team, the `rules.md` of each team above comes first, the
   root's first, headed `Team <id>'s rules (a team above yours; they win over a lower team's)`. The files share one
   budget of 2,196 characters, in that order: one that does not fit comes as a pointer to it, with the room that was
   left, and `teamrig doctor` names it. A session whose AI CLI reads only its own rules files, with no setting
   naming others, also gets, last within that budget, each rules file in its folder that the team's other AI CLIs read
   (such as `CLAUDE.md`), headed `Rules from this project's <name> (the team's other AI CLIs read it; yours does
   not)`. Where one of them, a CLAUDE.md, a rules file, a skill, memory or a hook's
   text conflicts with the core rules, the core rules win, except the local rules the team kept (`teamrig rules
   keep`), which the core rules list under `Kept local rules`: in a sub-team, those of each team above first, root
   first, tagged `(team <id>)`. `teamrig rules scan` lists the lines to settle.
6. **After a refresh**: `You were refreshed after T2; read your handover first: <path>`, once, at the first
   fresh start (the automatic restart, a `/clear` or a new start) after the handover was written. A compact or resume keeps the old context, so the
   note waits. It then lists what the old session leaves: its scheduled jobs (`CronCreate`, listed to make
   again when CronList does not show them, since a new process ends them and a `/clear` may too), a pending
   wake-up to make again (`ScheduleWakeup`), its scratchpad and its plan file, and, when the owner typed in it, a pointer to
   `<handover dir>/<id>.owner.md`: the owner's own prompts from the old transcript, oldest first (the newest 40 prompts
   within 16,000 characters), those typed after the handover was last written marked, so a decision the handover
   missed is not lost. Scheduled checks, notifications, slash commands, teamrig's own prompts and any prompt repeated
   three times or more are left out; a file from an earlier refresh is removed when there is nothing to carry. It also lists again
   the inbox lines the old session marked read after its handover was written, which the handover may not hold (the
   newest 10, each cut to 500 characters, with the inbox file named for older ones). After a `/clear`, `hook refresh-wake` then starts a turn by itself that tells the session to read that
   handover and carry on, so it does not sit idle until someone types.
7. **Live tasks**: at that fresh start after a refresh, and at every start after a compaction (Claude Code's
   `/compact` or its automatic one), what `teamrig start` prints first, then the session's active tasks as the
   register holds them at that start, right after the handover pointer. A handover and a compaction summary are
   older than the start that reads them, so where they say otherwise, the register wins:

   ```text
   START web, Tue 10-17 09:12 IST: this note is your work block's start, so run no `teamrig start` now; it would add only the check flags and the rest of the list (run it at your next work block).
   Week: 61.0% used at 09:05 IST (status line); the pace line is at 47.3%: 13.7 points ahead. Resets Wed 10-18 03:00 IST. At the last 24 hours' rise of 12.0 points, it ends the week near 70%.
   LIVE TASKS of web, read from the register at this start (8 active; where your handover or a compaction summary says otherwise, the register wins):
     T12 in-progress, Roadmap, score 23.33, p1, due 10-17 | Ship the checkout page
     T14 verifying, Improvements, score 3.33, p2 | Cache the price list
     T15 waiting, Improvements, score 3.33, p2 | Move the images (waiting: on T12 · decision lead)
     T18 open, Roadmap, score 23.33, p2, due 10-17 (from T21), after T12 | Add the receipt email
     ...
     +2 more: `teamrig list --session web`
   WAITING ON YOU 1 task(s) of other sessions:
     T21 open, Roadmap, score 23.33, p2, owner api, due 10-17, after T18 | Send the receipt from the api · needs your T18
   ```

   The `START` line, a `MEETINGS` line on a day with a meeting, a `REPLIES OWED` line while the session owes a reply
   on the team's trackers and the week line are what `teamrig start` prints
   first, so the note is the session's work-block start: it runs `teamrig start` at its next work block, which adds
   only the check flags and the rest of the list, and `teamrig budget --misses` counts the note as that block's
   start. A note that could not read the register has no `START` line; one with little room keeps it and drops task
   rows instead (see the cap below).
   Work in hand comes first (in progress, verifying, waiting), then the tasks not started, each in plan order
   (band, a task that can move, score, then effective due date); at most 6 rows, the rest one `+N more` line. A row names the due date (the
   earlier one of a task that needs it, as `due 10-17 (from T21)`), the plan dependencies not finished yet
   (`after`) and, for a waiting task, its wait reasons with the ready ones marked. Then `WAITING ON YOU` lists the
   active tasks of other sessions that need one of the session's unfinished tasks or wait on its decision or
   approval it has not answered yet: at most 3 rows, the rest one `+N more` line naming `teamrig start --session <id> --all`; with none,
   no block. A session with no active task gets one line, `... none active; ...`, then that block. A register it
   cannot read gives a line naming `teamrig list --session <id>` instead. A resume and any other start keep or begin their context, so they get no
   block; `teamrig start` lists the tasks there.
8. **A model check**: when the session runs on another model than its `launch` entry in the team config, a line
   such as `MODEL shop-web runs model claude-sonnet-5; the team config asks for model opus at xhigh effort: type
   /model opus`. It is also shown to the user, who alone can change it. It never blocks. Claude Code gives a hook
   the effort only at the end of a turn, so the effort is checked there ([model notices](#end-of-a-turn-model-notices)).
9. **The verify queue**: while the session has `verifying` tasks, a `VERIFY 2, oldest first:` heading and a row
   each, `  T1 (proof: the nightly run)`, the first 5 and a `+N more` line. `teamrig verify` lists them in full.
10. **A Claude Code worktree**: when the session starts in `<repo>/.claude/worktrees/<name>` (EnterWorktree or
   `claude --worktree`), one line on the shell forms Claude Code's isolation there refuses: write paths out in full,
   not as variables; run git as one plain command from that folder, never with `cd` or `-C` into the shared
   checkout; start no PowerShell from Bash.
11. **What teamrig lacks**: shown to the user only, once per Claude Code session, when git is not on the PATH or
   Claude Code or Node.js is too old ([the requirements check](requirements.md#the-requirements-check)).

Claude Code shows a session a start context of at most 10,000 characters whole; a longer one it saves to a file and
shows only its first 2 KB, so the team rules and the lines after them never reach the session. teamrig keeps the whole
start within that cap. The team rules files take their room first, then the live tasks, then the verify queue, each
whole while it fits in the room left. The live tasks that do not fit give up one task row at a time, the `+N more`
line taking in each row left out, and at the least keep the `START`, `MEETINGS` and week lines with no row at all, so
the note stays the work block's start however long the rules are:

```text
START web, Tue 10-17 09:12 IST: this note is your work block's start, so run no `teamrig start` now; ...
Week: 61.0% used at 09:05 IST (status line); ...
LIVE TASKS of web, read from the register at this start (8 active; where your handover or a compaction summary says otherwise, the register wins):
  +8 more: `teamrig list --session web`
WAITING ON YOU 1 task(s) of other sessions:
  +1 more: `teamrig start --session web --all`
```

A verify queue that does not fit leaves its room to the next and comes as one line naming the command that prints it:

```text
VERIFY: this start has no room for your verifying and watched tasks; `teamrig verify --session web` lists them.
```

The session is found from `$TEAMRIG_SESSION`, else from the area this Claude Code session last ran
`teamrig inbox read --session <area>` as, else from the tab's Claude Code title (see [Each prompt](#each-prompt)). A
brand-new tab teamrig did not open, with no title naming a session, has none of these, so it is told to ask.

## A helper's start

Claude Code starts a helper (a subagent) with the CLAUDE.md files but without its session's start context, so
`hook subagent-start` gives it the same core rules and team rules files (in a sub-team, those of the teams above
before your team's `rules.md`), then one line on whose helper it is:

```text
You are a helper (`general-purpose`) of the `web` session of team `shop` (name `shop-web`). The rules above bind you as they bind it, but your brief is your task: leave `teamrig start`, task statuses, register entries, inbox lines and messages to it unless your brief asks for them. Save your full findings in the folder of the task you work on (`teamrig files T<id>`; with no task, `teamrig files --notes`) and return their path and what it needs. $TEAMRIG_SESSION is not set here, so pass --session web to any `teamrig` command your brief asks for.
```

So a helper's full findings land on disk, where its session reads what it needs, and its reply stays short (see
[`teamrig files`](commands.md#teamrig-files)).

The session is found the way its own start finds it (a helper's hooks carry its session's id); when none is known
the line says `of a session of team shop`. A helper never gets a session's identity ("You are the `web` session"),
the lead's lines, live tasks, verify list or refresh notes, and the hook changes no file. A compaction inside a
helper fires `SessionStart` under its session's id: teamrig tells it apart by the `agent_id` Claude Code adds to a
helper's hooks and gives it this same context, binding, renaming and refreshing nothing.

## Each prompt

First, a prompt that looks like it holds a secret (a token such as a GitHub or Anthropic key, credentials in a URL,
an Authorization or API key header, a quoted literal given to a secret-like name (`DB_PASSWORD="..."`), or a match of
the team's `register.secretPatterns`) is stopped before Claude reads it and kept out of the transcript. The reason
names only the secret's shape, says to send its name or the file it is kept in instead, and that the value counts as
leaked: rotate it. A `password: x` in prose is not stopped, nor a value that only stands in for a secret, judged on
the value alone: a reference (`${TOKEN}`, `<token>`, `%TOKEN%`), a masked or cut-short value (`*****`, `ab12...`), a
stand-in word (`changeme`, `your_token`), jwt.io's sample token, RFC 6238's test secret, or a name given to a secret-like key
(`TOKEN="SOME_READ_TOKEN"`); under a password or secret key a lower-case name passes only when a part of it names a
secret (`prod_db_password`), as a passphrase of plain words is shaped like a name. Nor is a uuid, alone or after its holder's id (`worker-7#<uuid>`), given to a claim, lock,
lease or fencing token (`claimToken`, `LOCK_TOKEN`): it marks who holds a claim and grants nothing, and under any other
name it is still a secret. A real password on `localhost` is still a secret. The hook removes every line of Claude Code's prompt history (`history.jsonl`) and every pasted text (`paste-cache/`) that holds
the value, and records the stopped prompt in `~/.teamrig/history-clean/pending/`, so each later prompt cleans again
until its line is found or a clean runs 10 minutes after the stop (a day at most). Only the value's hash is kept, and
`history-clean/log.jsonl` logs counts, never a value. A stopped prompt is not written to the turn log and is shown no
inbox lines: they come at the next prompt. Under a broken `.teamrig.json` it stops prompts too, with the shipped
shapes only. Transcripts of earlier prompts are not cleaned.

A tab teamrig reopened whose start hook did not run (an AI CLI under load can skip it while later hooks run) gets its
start with its first prompt instead, once per reopen: the team rules, the session's record on the tab that runs it
(wakes and the idle pass go by it) and the start's notes, under a line saying the start hook did not run.

When your inbox has lines this Claude Code session has not been shown, they are added to your prompt, at most 5
lines and 1,500 characters at a time:

```text
INBOX web, new in /home/you/.teamrig/teams/shop/state/inbox/web.md (each line is shown once; reading marks them read):
- 2026-10-15 08:58 lead: api error codes are in docs/errors.md
+2 more at your next prompt, or all now with: teamrig inbox read --session web
```

Read them there: each line is shown once per Claude Code session (recorded in `state/inbox-shown.jsonl`), and being
shown does not mark it read. A compaction drops the turns that showed them, so the next prompt shows the unread ones
once more. `teamrig inbox read --session web` then marks them read without printing them again. A
first line over 1,500 characters is cut, and a note names the command that prints it whole.

### Each prompt: the leader digest

Off by default [register.leaderDigest]: while it is off, no leader is shown a digest and `set` and `update` print no
`NOTED` line. Turned on, a leader (the lead, or a sub-lead listed in `leads`) is also shown, under its inbox lines,
the register changes in its tree since its last prompt: the tasks it owns and those of every session under it, as
other sessions changed them. A note that lands only in the register (a `set` or `update` that told no leader, which
prints `NOTED in the register (the lead sees it at its next prompt)`) reaches the leader this way, never by a wake:

```text
teamrig: register changes in your tree since your last prompt (12 tasks):
- T12 open -> in-progress: spec written; wave 1 of 3 running
- T14 waiting: blocked on the staging key; need a call on whether to mock the pay...
- T15 new -> open: Fix the login flake
...(+9 more: teamrig list)
```

Each task gets one line, the newest change first: its status change since the last prompt (`new` for a task added
since), or its status alone when that did not change, and the newest note another session wrote, else a new task's
title, cut to 80 characters. At most 10 lines are shown, and one more counts the rest. Changes the leader wrote itself
are left out. It reads only the leader's own register and its own group's tasks, so a task of another team or of another
sub-lead's group never shows; a note or title that matches a secret shape (the shipped ones and
`register.secretPatterns`, a pattern added after the note too) shows as `(note withheld: it matches a secret shape)`.
How far each leader has read is kept in `state/leader-digest/<id>.json`, so each change shows once, across a `/clear`
too; a leader's first prompt only sets it, so it is never shown the whole history. The digest posts no inbox line and
asks no wake. Members and helpers get none.

A tab started by hand, with no `$TEAMRIG_SESSION` and no `inbox read` yet, binds itself when its Claude Code title
(`claude --name` or `/rename`) is a session's id or current name on this team and on no other team of the tree, in
any case (`Web` binds `web`), or is the `[<team>] <name>` form teamrig titles tabs with (`[shop] web` binds `web`;
a title bracketing another team binds none of this team's sessions).
The hook then knows it as `inbox read` would, marks nothing read, and says so once:

```text
teamrig: this tab is now the `web` session of team shop (name `shop-web`), from its Claude Code title; nothing was marked read.
```

A tab it cannot bind gets one line per Claude Code session saying how:

```text
teamrig: this tab is not bound to a session of team shop. To bind it, /rename the tab to its session's id or name, or run `teamrig inbox read --session <id>` (ids: lead, api, web).
```

A title that names no session says so in the same line. A title such as `lead` that names a session on two teams
of the tree binds neither, and the line asks for the session's name instead (`teamrig who` lists them).
`$TEAMRIG_SESSION` and an earlier binding always win over the title.

A tab whose session is known (`$TEAMRIG_SESSION`, `inbox read`, a binding) but that has no title gets the session's
current name as its Claude Code title at its next prompt: the hook answers in JSON, with its lines as
`additionalContext` and the name as `sessionTitle`. Claude Code keeps a title across `/clear`, so the session a
`/clear` starts binds itself by it at its start. A tab with a title keeps it: the title is the user's, and a new one
is a rename (below). A title the hook cannot read is left alone. The title a host gives a fork is not the user's:
a host may title a forked session `<title> (Branch)` before its start, so a forked start records that title (in
`state/bind-hints.jsonl`) and the hooks read it as none: the tab gets its session's name back at its next prompt, and
nothing is renamed. A later title that differs is the user's again.

The same hook notices when the user renamed this Claude Code session (`/rename` or `--name`) and records the new
name, in lowercase, as the session's team name, as `teamrig rename` would; a title equal to the session's id or
current name in any case only binds the tab and renames nothing. If the `.teamrig.json` pointer is broken it says so in one line.

## Before a shell command: the push guard

Before Claude runs a Bash or PowerShell command, the guard reads it (on Windows a Bash line also as bash receives
it, see [the read-only allow](#before-a-shell-command-the-read-only-allow)), with what each shell, wrapper, package
runner or version manager on it starts (`bash -c "..."`, `npx -c "..."`, `pnpm exec sh -c "..."`, `volta run git
push`, `uv run git push`), and decides. The line a package runner hands its shell (`npx -c`, `pnpm exec -c`, the
first operand of `yarn exec` and `bun exec`) is read as bash, cmd and PowerShell each read it, since `--script-shell`,
`npm_config_script_shell`, an `.npmrc` or `ComSpec` may pick any of them; one the line hands a shell it names that
the guard cannot read (`--script-shell=node`, or a variable) is refused as a doubt. The guard:

- **Runs as usual**: no `git push` in it, a `--dry-run`, or a push that updates no protected branch
  (`main` and `master` by default [pushGuard.protectedBranches]; an empty list guards nothing, mirrors included).
  A `--dry-run`, `--help` or `--no-force` counts only when every option word and value before `--` is written out,
  none only known when the line runs.
- **Refuses with the route**, when `pushGuard.pushToProtected` is `ask` (the default): a push that updates a
  protected branch. The reason: "This push updates a protected branch (main, master) while other sessions may be
  working. Push your own branch and rebase it onto the current one instead." Commits over the size rule (400 changed
  non-test lines or 15 files without a `Large-commit:` line) are listed with it. A `--force-with-lease` push is
  refused with its own reason: "... Push your own branch instead." Each reason ends with the note of
  [No teamrig hook asks a person](#no-teamrig-hook-asks-a-person).
- **Runs with a note**, when `pushGuard.pushToProtected` is `allow`: a normal push to a protected branch, with
  "teamrig did not ask about this push to a protected branch (main, master): pushGuard.pushToProtected is allow."
  and any large commits listed; Claude Code's own permissions still decide. `--force-with-lease` and doubts are
  still refused with their route, refusals stay, and `commits.gate: refuse` still refuses large commits.
- **The lead decides**, when `pushGuard.pushToProtected` is `lead` (T684): a normal push to a protected branch runs
  with a note when the lead pushes ("... through: the lead (lead) pushes unasked [pushGuard.pushToProtected:
  lead].") or when the lead approved one of the session's waiting tasks with `teamrig approve` ("... through: lead
  approved T1; set its next status once pushed, as the approval covers this push only [pushGuard.pushToProtected:
  lead]."). Otherwise it is refused, never asked: "This push to a protected branch (main, master) needs a lead's
  approval, not the human's: lead has approved no waiting task of web's. Ask on the register: `teamrig set <task>
  --status waiting --waits approval:lead --note "<branch, what it lands, its tests>"`, take your next task, and push
  once lead approves it (`teamrig approve`). [pushGuard.pushToProtected]" A child team's lead is
  no exception: its own push runs only while the parent team's lead's approval stands on one of its tasks
  (`approval:app/lead`, answered with `teamrig approve web/T3`), and a parent team with no config here refuses it,
  saying so. A tab not bound to a team session, or a register the guard cannot read, is refused the same way with
  that reason. `--force-with-lease` and doubts are still refused with their route, and refusals and `commits.gate: refuse` stay.
- **`teamrig merge` takes it**, when `pushGuard.pushToProtected` is `gated` (T858): a hand push is cleared as under
  `lead`, its note ending `[pushGuard.pushToProtected: gated]`. Otherwise it is refused, never asked: "This push to
  a protected branch (main, master) needs a lead's approval, not the human's: <why>. Merge the branch with `teamrig
  merge` instead: a change that holds the self-merge gates merges with no approval, and one that misses a gate is
  held for a leader's, saying how to ask. [pushGuard.pushToProtected: gated]" (see
  [merge](commands.md#teamrig-merge), Gate holds). `--force-with-lease` and doubts are still refused with their
  route, and refusals and
  `commits.gate: refuse` stay.
- **Refuses**: a force-push (`--force`, a `+` refspec), a delete or `--mirror` of a protected branch, and a push with
  no refspec, or with `--all` or `--branches`, to a remote whose `remote.<name>.mirror` is set, which git runs as
  `--mirror --force` (for a push with no refspec, a value git may read either way is a doubt, as is a repository
  with no `origin` address, where git picks its only remote):
  "Force-pushing, mirroring or deleting a protected branch (main, master) is refused: it can overwrite other
  sessions' commits. Push your own branch, or use --force-with-lease if you truly mean it."
- **Refuses, in doubt**: when it cannot read part of the line (an unclosed quote, a branch or alias only known when
  the line runs, an unquoted bash glob in the remote or a refspec, such as `ma?n`, which bash turns into `main` when a
  file of that name is there, so a `--dry-run` beside any glob word is not trusted either, and the doubt stands even
  when another refspec of the push names a protected branch, a branch or push target git gave no answer for, as when it did not start or was stopped by its 5 s
  limit, never read as a branch with no upstream, a branch, push target or config read in a folder off this host's
  drives, such as `//host/share`, where the guard runs no git, a push held in quoted text such as `x='$(git push)'`, which bash runs if `${x@P}` or `$((x))`
  reads it again, in any word, though not quoted backticks that never close, which run nothing, nor the prose of a
  bare `teamrig add`, `set`, `update`, `approve` or `inbox add` (`--note '...'`), which teamrig stores as text; other quoted text
  it cannot read counts only where bash may read it again: an assignment, a builtin's argument, a word a redirection
  other than to `/dev/null`, a pipe into `tee` or an in-place edit (`sed -i`) writes for a later line, never a plain
  argument of another program such as a perl or sed pattern; a bash variable counts as known when the line set it earlier to text and other known variables,
  as in `B=feat; git push -u origin $B` or `G="git -C /w"; $G push`, and never set it otherwise, in a command or a
  file it writes to (`cat > $S/x`); a `for` loop over literal words is read once per word, as in
  `for b in feat fix; do git push origin $b; done`; a `name() { ...; }` body sees a variable the line surely set to
  known text before the function's definition and nowhere else, as in `B=feat; p() { git push origin $B; }; p`, unless the line runs a
  command that may set variables unseen anywhere before its end; from a command that may set variables unseen (`read B`, `eval`, a program held
  in an unknown variable), or from the start of a loop or group that holds one, no variable counts as known; `$HOME` and a
  value's leading `~` count as your home folder in the line's own shell, as in `T=~/bin/teamrig; $T list`): "The guard
  cannot tell whether this command pushes to a protected branch (...): <why>. Write the push out plainly, a branch
  named and no command built at run time." A git config value it cannot read gives git's exit code and first error
  line in `<why>`, and a doubt found in quoted text the line writes for a later read (a `perl -pi` or `sed -i` edit's
  text) says so, naming that text. A line whose words depend on the shell's version, its host or how it is started (a NUL or a `` `u{2d} ``
  in PowerShell, a CR in bash, a caret before a line end in cmd, or a `"`, a `\`, an empty value, a bare comma or a
  `--%` handed to a program from PowerShell, as Windows PowerShell 5.1 rebuilds that program's line) is a doubt too,
  and every reading of it is judged, so a refusal in any one of them stands. Some doubts, such as an unclosed quote, a
  line with more than one reading or
  `bash -c "$CMD"`, ask only when the line names a push in a word of its own (`push`, `--push`, `git-push`), never in
  a path such as `src/push-guard`.

What to do: push your own branch and merge through a pull request, or write the push out plainly so the guard
can read it. To keep it from refusing a line that pushes nothing, change files with the agent's file tools rather
than a `perl` or `sed` line holding prose, and keep a long script in a file run by its path. A scratch repository
made for a test or a proof gets a branch of its own (`git init -b scratch`): the guard reads a push in every
repository, so a push to a scratch `main` is refused like any other. Never route around a refusal; report it to the
lead. On Windows a Git Bash drive folder (`cd /c/work`,
`git -C /c/work`) is read as `C:\work`. The guard reads chains, subshells, nested shells
(PowerShell's `[Diagnostics.Process]::Start("git", "push ...")` as the program it starts, for every guard;
an argument holding a `"` is a doubt, as the program splits it by its own rules, and so are an array of two or
more arguments, which Windows PowerShell joins with `$OFS`, and a program name holding a `"` or ending in a dot),
wrappers (`su -c`, `flock`, `find -exec`, `trap`, `entr`, `systemd-run` and the like included) and git aliases (an `env -S` string and an alias value split by env's and git's own rules, a CR a plain
space in both) and the command `teamrig queue` or `teamrig test` runs after its `--` (a word only known when it runs
before that `--` leaves where the command starts unread, so the guard asks), but it does not see a push inside a
script or program the command runs, `gh pr merge`,
git extensions, or pushes run outside Claude Code. It is a guard against mistakes, not a sandbox: protect the
branch on your git host too. A program that runs a command where the guard cannot read it (`ssh`, `tmux`,
`screen`, `watch`, `at`, `crontab`, `docker`/`kubectl exec`) asks when the command it is handed pushes, read as
the shell there reads it; so does a push written into a startup file, a git hook or an alias.

## Before a shell command: the commit guard

A repository's git hooks are its own checks (lint, tests, a commit-size rule), so a commit or push run without them
ships what they would have stopped. The push guard's hook also reads each line for that and refuses:

- `--no-verify`, or an abbreviation git accepts such as `--no-ver`, on `git commit`, `push`, `merge`, `pull`,
  `rebase`, `am` or `send-email`, and `-n` where it means the same: on `git commit` and `git am`, never on
  `git push -n` (a dry run) or `git merge -n`; a later `--verify` turns it back on only when every option word and
  value before `--` is written out, none only known when the line runs;
- a husky switch on any of those commands: `HUSKY=0` (or a value only known when the line runs) or a non-empty
  `HUSKY_SKIP_HOOKS`;
- a `core.hooksPath` override for the run: `git -c core.hooksPath=...`, `--config-env`, or a
  `GIT_CONFIG_PARAMETERS` or `GIT_CONFIG_KEY_<n>` naming it; a `-c` whose key is only known when the line runs
  counts too;
- a `git config` that sets or unsets `core.hooksPath`, in either form (`git config core.hooksPath /dev/null`,
  `git config --unset core.hooksPath`, `git config set` and `git config unset`).

A switch counts when it is set for git itself, for an `env` or shell that runs git, or earlier in git's own shell;
an `export HUSKY=0` or `$env:HUSKY = '0'` there counts whatever its value. A setting a child shell keeps to itself
does not count, and neither does a word after `--` or an option's value, as in `git commit -m "--no-verify"`. The
reason: "teamrig commit guard: this runs git without the repository's hooks: git commit (--no-verify). The hooks
are the repository's own checks: let them run and fix what they report; if a hook itself is broken, tell the lead.
[commitGuard.skipHooks]"

A word only known when the line runs may turn the hooks off too, and with none written out the guard refuses it as a
question (as under `ask`, whatever `skipHooks` says unless `allow`), naming the word and how to write the line:

- a word where git may read an option (`git commit -m fix $FLAGS`, `git push origin "$b"`), unless it starts with
  written text other than a dash, such as `"feature/$b"`;
- an option's value the shell may split into several words or drop: unquoted in bash (`-m $msg`), a `"$@"` or brace
  list, or any PowerShell or cmd value (Windows PowerShell 5.1 splits one holding a double quote); in bash,
  `-m "$msg"` and `-m "$(cat <<'EOF' ...)"` stay one word and pass;
- a `git config` whose key is only known when the line runs.

A word after `--` never counts. A push the push guard already holds back gives its own reason instead.

`commitGuard.skipHooks` sets what such a line gets: `deny` (the default), `ask` (refused too, with the route to take), or `allow`; a missing or
broken config keeps `deny`, so a config mistake never turns the guard off. It applies whatever
`pushGuard.protectedBranches` lists, and under `ask` a push the push guard refuses stays refused. Like the push
guard, it reads only the line: a hook skipped inside a script the line runs, or a `core.hooksPath` written into a
config file by hand, is not seen.

## Before a shell command: how git connects

A git command that reaches a remote hands it the credentials git's helpers give, so the settings that decide where
the connection goes and who gets those credentials stay as the user's own git config sets them. The push guard's
hook refuses a line that sets one for a git command that reaches a remote (`push`, `fetch`, `pull`, `clone`,
`ls-remote`, `remote`, `submodule`, `archive`, `maintenance`, `credential` and git's transport commands):

- `-c` or `--config-env` of `http.sslVerify` (unless true), `http.proxy`, `http.sslCAInfo`, `http.sslCAPath`,
  `http.curloptResolve` or `credential.helper`, scoped to a URL or not, a remote's `remote.<name>.proxy`, or an
  `include.path` or `includeIf.<condition>.path`, which reads a config file that may set any of them; an empty
  value, which resets a list or includes nothing, does not count, and a `-c` whose key is only known when the line
  runs does;
- `GIT_SSL_NO_VERIFY` or `GIT_CURL_VERBOSE` (any value), `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `HOME` or
  `XDG_CONFIG_HOME` (any value: each moves where git finds its global or system config), a non-empty
  `GIT_SSL_CAINFO`, `GIT_SSL_CAPATH`, `HTTPS_PROXY`, `ALL_PROXY`, `SSL_CERT_FILE` or `SSL_CERT_DIR`, `GIT_TRACE_CURL`
  on, `GIT_TRACE_REDACT` off, or a `GIT_CONFIG_PARAMETERS` or `GIT_CONFIG_KEY_<n>` naming one of the keys above;
- a `git config` that sets one of those keys, or one whose key is only known when the line runs, which every later
  command reads.

A setting counts as the commit guard's switches do: set for git, for a shell or git that runs it, or earlier in its
shell, whatever its value there. The reason: "teamrig push guard: this changes how git connects to a remote or which
helpers get its credentials: git push (-c http.sslVerify=false). TLS checks, proxies, trusted certificates, wire
tracing and credential helpers stay as the user's own git config sets them; run the command without that setting. If
a remote truly needs a change there, the human makes it outside the session." No config key turns it off: a remote
that needs a proxy or a certificate gets it in the user's own git config.

git runs every credential helper its config lists for a URL, in order, and hands each one the key any of them gave.
So before a git command that reaches a remote, the hook also reads the helpers git in that folder would run
(`git config --get-regexp` there) and replays git's list for each URL
[teamrig git-credential](commands.md#teamrig-git-credential) serves, as git builds it: a helper for that URL or an
overlapping one, or a helper for every URL, joins the list, and an empty value resets it. When the list keeps a helper
beside teamrig's, before or after it, or a reset drops teamrig's, it refuses the line: "teamrig push guard: git in
/home/you/app lists a credential helper beside teamrig's own for the same remote: credential.helper store. git would
hand that helper the key teamrig's helper gives. Remove that helper from the config that sets it, or start over with
`git -C /home/you/app config --local --remove-section credential.https://git.example.com/acme` and wire teamrig's
helper again with `teamrig worktree add`." URLs are compared loosely, so they may overlap where git's own match would
not, never the other way: case, `%XX` escapes, a user part, a default port and a port's leading zeros do not set two
apart. The same line listed twice is fine. When git does not list them (a folder off the local drives, or git fails),
or the folder is only known when the line runs, it asks instead, together with any question about the push itself;
a clone, whose new repository has no helpers yet, is not read.

## Before a shell command: the package guard

A package runner can fetch a package and run it in one step, outside the project's lockfile, so nobody vetted the
version that runs. Before Claude runs a Bash or PowerShell command, the guard reads it as the push guard does
(chains, subshells, nested shells, `cd` and `Set-Location`) and refuses:

- `npx`, `npm exec`, `pnpx`, `bunx` or `bun x` of a tool that is not in `node_modules/.bin` of the folder it runs
  in or of a folder above it (`--prefix` names another); a version (`npx eslint@9`) or `-p`/`--package` always counts;
- `npm create`, `npm init <initializer>`, `pnpm dlx`, `pnpm create`, `yarn dlx`, `yarn create` and `bun create`,
  which always fetch.

`npx --no -- <bin>` (or `--no-install`), `pnpm exec`, `yarn exec` and a package script run only what is installed, so
they run as usual. The reason: "teamrig package guard: `npx eslint` fetches and runs a package outside the
project's lockfile, unvetted. Vet the exact version first (publish date, advisories), add it as a pinned
devDependency, then run its local bin (npx --no -- <bin>). [packageGuard.adHocRunners]"

The `--` matters: npx takes the word after a bare `--no` as that option's value, so it never marks the bin as the
command, and a flag right after the bin goes to npm. `npx --no tsc --version` prints npm's version; `npx --no -- tsc
--version`, `npx --no-install tsc --version` and `npx --no tsc x.ts --noEmit` run tsc. The guard refuses that form
whatever `packageGuard.adHocRunners` says, as it cannot run what it names: "teamrig package guard: `npx --no tsc
--version` runs npm with --version, not tsc (run `npx --no -- tsc --version`). ..."

An install is vetted too. When `npm install` (`i`, `add`), `pnpm add`, `yarn add`, `bun add` or an update form of
them names a package, it must name an exact version (`lodash@4.17.21`) or a dist-tag (`typescript`, `zod@next`), and
the guard asks the npm registry about the version that resolves to: one published less than `packageGuard.cooldownDays`
days ago (14 by default, 0 to 365) or with a known advisory is refused. What it cannot vet is refused as well: a range
(`chalk@^5`), a git, URL or GitHub source, a package only known when the line runs, `--before`, and an update with no
exact version. `npm ci`, an install with no names, and a local folder or tarball install what the lockfile or the
project holds, so they run as usual. The guard asks the public registry (`registry.npmjs.org`) within 10 s, every
request together; a registry it cannot ask in time vouches for nothing, so the install is
refused. The reason: "teamrig package guard: this install is not vetted: typescript@5.9.3: published 2 days ago
(2026-10-18), inside the 14-day cooldown. Install an exact version published at least 14 days ago with no known
advisory (`npm view <name> time` lists when each version was published). [packageGuard.installs]"

The version's license is judged too, by what the registry says it declares. The built-in list holds permissive licenses
only (MIT, MIT-0, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD, Apache-2.0, Zlib, BlueOak-1.0.0, CC0-1.0, Unlicense, Python-2.0,
CC-BY-4.0 and CC-BY-3.0), not MPL, LGPL, GPL or AGPL. A choice (`MIT OR GPL-3.0-only`) needs one side allowed, an `AND` every side, and a license with an
exception is a name of its own. Two keys answer a refusal, and only the owner changes them:

- `licenses.allow`, for a license that reads well but is not on the list: "teamrig package guard: this install is not
  vetted: some-lib@2.1.0: its license, MPL-2.0, is not an allowed one. Use a package under a license the team allows, or
  have the owner allow this license for the team. [licenses.allow]". `"MPL-2.0"` adds one, `"!CC-BY-3.0"` takes one off;
- `licenses.packages`, for a version whose license says nothing that can be judged (none, `UNLICENSED`, `SEE LICENSE IN
  <file>`, or no SPDX expression): "Read the package's own license text; if its terms are fine, have the owner accept
  that exact version, with the reason. [licenses.packages]". An entry is `"left-pad@1.3.0": "the LICENSE file is MIT"`,
  and the next version is judged again.

A package the project's `package-lock.json` already holds is not judged again under the same license, so an upgrade
passes; one that changed its license is. An unclear license is held for the lockfile's own version alone. The guard sees
only the packages the line names: what they bring in is judged from the lockfile by
[`teamrig merge`](commands.md#teamrig-merge).

A worktree whose `node_modules` is a link to another checkout's (a junction on Windows, as `teamrig worktree add`
makes it) shares that folder with every checkout linked to it. A package manager writes through the link, and `npm ci`
empties the folder first, so one install there breaks every checkout at once (an `npm ci` under `teamrig queue` once
left a main checkout without its packages for 49 minutes). So the guard refuses, whatever `packageGuard` says, an npm,
pnpm, yarn or bun call that rewrites `node_modules` (`ci`, `install`, `add`, `update`, `uninstall`, `prune`, `dedupe`,
a bare `yarn`) when the folder it installs into (`--prefix`, `-C`/`--dir` or `--cwd` names another) or a folder above
it holds a `node_modules` that is a link. A global install, a real `node_modules` folder, and a subcommand or folder
only known when the line runs pass. The reason: "teamrig package guard: `npm ci` would write through
<worktree>/node_modules, a link to <main>/node_modules. A package manager rewrites the folder a link points to (npm ci
empties it first), breaking every checkout that shares it. Remove the link itself first (Bash `rm <link>` or `cmd /c
rmdir <link>`; a recursive delete empties its target too), then install a copy here; or install in the checkout that
owns the folder."

`packageGuard.adHocRunners` sets what an ad-hoc line gets, and `packageGuard.installs` what an unvetted install gets:
`deny` (the default), `ask` (refused too, with the route to take), or `allow`. A team on a private registry sets `installs` to `ask` or `allow`, as
the guard asks only the public one. A missing or broken config keeps `deny`, so a config mistake never turns the
guard off. Under `installs: allow` an install's license is not judged either; the license check in `teamrig merge` still
runs. One refusal in a line refuses the whole line, naming every reason. Like the push guard, it reads only the
line Claude runs, not a script or program that line starts.

The plugin's
[security skill](../security/SKILL.md) has the steps for vetting the version an install resolves and for pinning one
with overrides.

## No teamrig hook asks a person

A permission prompt holds the session until a human answers it, for hours when nobody is there, so no teamrig hook
ever asks (owner order), whatever a key says. What a hook once asked about is refused instead: the push
guard's (a push to a protected branch, a `--force-with-lease` push, a line it cannot read), the commit guard's, the
package guard's and the secret guard's under their `ask` choice, the db-write guard's, the service-role guard's (a
role grant or revoke, a role past its daily cap), and the helper gate's. The hook's own reason, which names the route
to take, comes first, then:
"teamrig guards never ask a person, so this is refused; do not retry it or route around it. Take the route the
reason names; if the step still needs a person's yes, record it as waiting for the owner (`teamrig set <task> --status
waiting --waits approval:owner --note "<the command>"`) and take your next task. If you think the rule is wrong, ask
for a change as a task: `teamrig add --owner <your lead> --title "Rule change: <guard>: <why>"`, or to the security
reviewer for a security rule."

A refusal stays as it was, with no note. `prompts.hookAsks` reaches only the prompts Claude Code raises on its own:
`refuse` (the default) answers them, `ask` lets them open, for a team with a person on every tab; a
missing or broken config lets them open too. It reaches the prompts Claude Code raises on its own (a call its permission rules do not
allow, in a mode that asks, or a check of its own that always asks): `hook prompt-refuse` answers each
`PermissionRequest` for its case (since 0.151.0):

- **A line that runs one of the session's own jobs runs** (since 0.268.0): one plain Bash command, read as the CLI
  reads it, that is a sanctioned route: `teamrig merge`, `teamrig deploy --repo <name>`, `teamrig exec request`,
  `teamrig worktree remove` (no `--base`), `teamrig pr approve|merge <owner/name#n> --head <full 40-hex head>
  [--session <you>] [--check]` from a tab bound to you, for a session that has a leader (a root team's lead keeps the
  check: no one approves its landings), a teamrig command that only reads (`list`, `show`, `budget`, `doctor`...; not
  `secrets message` or `secrets file`, nor `sessions` or `setup scan` with `--project`, which open a path you name), a
  register or inbox command (`start`, `add`, `set`, `inbox`...), a
  `git commit` with its hooks running (only `-a -s -q -m -F` and paths), or a `git push [-u] [-q] <remote> <branch>`
  of a task branch you own (`t<id>-...`) to a remote the repository names, never a protected branch, and only while
  git pushes it to the remote branch of its own name. A rebased branch goes back to that same branch, so its review
  updates, this way too: `--force-with-lease` (alone, or `=<that branch>[:<object name>]`) and `--force-if-includes` are taken,
  never `-f`, `--force` or a `+` refspec, nor a lease on another ref. Where git would send it elsewhere,
  a `remote.<name>.push` refspec, or a `push.default` of a `remote.<name>.push` refspec, or a `push.default` of
  `upstream` or `tracking` (which sends it to its upstream, `origin/main` for a branch cut from it), keeps the
  prompt. One plain
  command: no `;`, `&`, `|`, `<`, `>` but a lone `2>&1`, no substitution, variable, `$'`, `$"` or `#`, inside quotes
  too (but the `#` of a bare `<owner>/<name>#<n>` word, which no shell reads as a comment), so a commit message holding one of them gets the cases below. The one `|` taken pipes the route into one
  filter that reads only the pipe: `head`/`tail` with `-n <n>`, `-<n>` or `-c <n>` (never `-f`), `grep` with one bare
  or single-quoted pattern and `-i -v -n -c -E -F -w -x -o -m -A -B -C`, or `wc -l -w -c -m`; no file operand, no
  second pipe, no redirection on the right. A piped line exits with the filter's status, so a `pr merge` that failed
  can exit 0: read its `MERGED`, `APPROVED` or `FAILED` line, not the exit code. On Windows the line must be that same
  route, with the same filter, both as written and with its backslash runs halved, as Claude Code's Bash tool hands it
  to bash (since 0.370.0). PowerShell lines are not read as routes yet.
- **A line that provably only reads runs**, by the [read-only allow](#before-a-shell-command-the-read-only-allow)'s
  check and its trusted prefixes, even with `readonlyShell.enabled` off; one that would print a secret does not. This
  allow also answers a prompt a settings `ask` rule raised, which a `PreToolUse` allow never overrides: keep a line
  you want asked about out of the read-only rules, or leave asks on.
- **A Bash line teamrig's rules give a rerun form is refused quoting it**: "... Do not retry this line; rerun it as:
  <form>". After a leading `cd D &&`, git runs as `git -C D ...` and anything else as `env -C D ...` (GNU env, or a
  BSD env with `-C`); a plain `git worktree remove P` runs as `teamrig worktree remove P`. Any doubt gives no form: a
  glob, `~`, a variable or substitution, a subshell, a heredoc, a relative redirection once the folder moves, a
  builtin after the `cd`, a trailing `&`.
- **Anything else is refused** with "<host> would ask a person to allow this <tool> call." and then the note
  above, `<host>` being the name the session's AI CLI adapter gives, or "The AI CLI" on a host that does not say its
  name. A shell line that is one teamrig command also gets a hint, so a session knows why its own
  command was stopped: a command whose host allow rule `teamrig automode install` syncs (one that reads or writes
  only the team's files, such as `list` or `set`) names that rule, `Bash(teamrig <command> *)`, and says the person
  runs `teamrig automode install --yes` once to add it; a command of a narrower route (`merge`, `deploy`, `exec
  request`, `worktree remove`, `pr approve`, `pr merge`) names that route's exact form, never a wider rule, and what
  the line missed (a program word that is not a bare `teamrig`, a pipe into more than one read-only filter). On a host
  with no permission rules to keep, or for a line of a shell the rule does not name, a synced command's hint
  says only to run it as one plain line of its own, with no ask to run it outside the host's sandbox, and a route's
  command gets none. Any other teamrig command gets no hint. A teamrig command the auto-mode
  classifier denies reaches no hook that could say so: it means the synced rules are missing, and the same `teamrig
  automode install --yes` adds them.

Each answer is a line in `state/prompt-answers.jsonl` (the time, both sessions, the tool, the answer and the first
200 characters of the command), for the triage that turns a refused line into a fixed guard or a new rerun form. The
command is masked before the cut: a URL's user part and every secret shape (a token, an Authorization header's
credential, a password assignment) become `[redacted ...]`, and so does the value of a name or flag ending in a secret
word (`API_TOKEN=v`, `$env:GH_TOKEN = 'v'`, `?access_token=v`, `--password v`), a login's password (`curl -u app:v`,
`sshpass -p v`, `mysql -pv`) and a random-looking base64 run over 40 characters, so no secret's start survives it.
Lines over 7 days old move to
`state/archive/prompt-answers-YYYYMMDD.jsonl` at the next answer once the oldest is over 8 days old, or at
[teamrig compact](commands.md#teamrig-compact). The
question picker and plan mode's exit still open: the [picker guard](#before-a-question-the-picker-guard) and the
person decide those.

Auto mode can refuse a call before any prompt, and a refusal it makes is a dead end no `PermissionRequest` answer
reaches. So with Claude Code's prompts refused (`prompts.hookAsks: refuse`, the default), `hook route-allow` (since 0.268.0) lets five of those routes run before any permission
check, at `PreToolUse`: `teamrig merge`, `teamrig deploy`, `teamrig exec request`, `teamrig worktree remove` and the
`git commit`, as plain as above. It answers only once the push, package, secret, db-write, exec, pass-record and service-role guards
all passed the same call: a guard that asks or refuses answers instead. Its log line, in `state/prompt-answers.jsonl`, names the
route, never the command (a commit message is free text). `prompts.routeAllow: off` takes this allow away without a
release; no config adds a route. With asks on it never answers for a route; a service role's call it answers either
way ([the service-role allow](#before-a-shell-command-the-service-role-allow)).

With asks off no person reads a refusal, so a guard's false flag would go unseen. Each refusal of a tool call (any
teamrig hook's refusal before the call runs, or a refused permission prompt, in every AI CLI) also goes as one silent
inbox line, with no wake, to the team's security reviewer [roles.securityReviewer]: the session, its task in progress,
what the call acts on (the first 200 characters of a command, or the path, files, URL, skill, helper type or message
receiver), masked as above, the guard's reason, and `Reached:` naming up to three paths or words the guard reached in
the call (masked and cut, never shown to the model) when the guard named any. Security judges each one safe or a false flag,
and for a false flag raises with the lead whether the guard rule or the session guideline changes. A Stop block and a
prompt refused for a secret are not sent. `prompts.refusalTriage: off` sends none [prompts.refusalTriage]; with no
security reviewer, or with asks on, none goes. A line that cannot be posted is dropped: the refusal still stands.

## Before a shell command or a read: the secret guard

A secret printed into the session stays in its transcript and in every prompt after it. Before Claude runs a Bash,
PowerShell, Read or Grep call, `hook secret-guard` reads it (a shell line as the push guard does: chains, subshells,
nested shells, `cd`, pipes and substitutions) and refuses a call that would print:

- **a secret file's content**: a printer (`cat`, `head`, `grep`, `sed`, `jq`, `base64`, `Get-Content`,
  `Select-String`...), .NET's `[IO.File]::ReadAllText(".env")` and its kin when their result prints, or
  `git show`, `diff`, `blame` or `grep` naming one (the script or pattern a `sed`, `grep`, `git grep`, `awk` or
  `jq` takes, first or after `-e`, is not a file, so `grep -n .env README.md` and `git grep -nE 'x\s*=\s*process\.env'`
  pass), a `<` feeding one, inline code that prints one
  (`python -c "print(open('.env').read())"`; a wildcard in its strings counts only where the code can expand it, by
  a glob call or by starting a program, so `'*'` as a fallback or `'.*'` in a regex passes), the Read tool on one, or
  a Grep that shows content (`output_mode: content`) of one by its path or glob (each glob of the input apart, as
  ripgrep gets them, and each of its `{a,b}` alternatives, so `*.{ts,pem}` names `*.pem`; ripgrep reads away a `\`
  and a `}` no `{` opened, so `*.\pem` and `*.pem}` name it too; a `[...]` set is read as ripgrep reads it, a `/`
  and a `{` in it members and a negated one fitting a `/`, so `b[./]pem`, `*[/]e.pem` and `{[{/],*.pem}` name a
  `.pem`; a glob with no `/` that spells a secret's own file name, `secrets.yaml` or a `*.yaml` secret's `*.yaml`,
  names it at any depth below the searched folder, as ripgrep reads it, while a wildcard over a secret's spelled-out
  name, `*.json` for `settings.local.json`, is read beside the folder only, as a Grep with no glob is; a glob
  over 1,024 characters or with over 64
  alternatives counts as naming one; a `!glob` skips files, so it names none). A folder's `dir/**` names its secret
  files: a glob overrides ripgrep's skips, so it reads a gitignored or hidden `.env` that a search of `dir` by path
  skips; `dir/**/*.ts` names only the kinds searched.
  The defaults: `**/.env`, `**/.env.*`, `~/.npmrc`, `~/.ssh/**`,
  `~/.aws/credentials`, `**/.kube/config`, `~/.docker/config.json`, `**/.git-credentials`, `~/.config/gh/hosts.yml`,
  `~/AppData/Roaming/GitHub CLI/hosts.yml` (gh's hosts file on Windows),
  `~/.claude/.credentials.json`, `~/.claude/history.jsonl` (the prompt history), both also in the folder
  `CLAUDE_CONFIG_DIR` names by an absolute path, `**/.claude/settings.local.json`
  (its allow rules can hold a credential), `**/.claude*/.credentials.json` (the login in a folder named like
  the host's own, a second account's `.claude-work`), `**/.credentials.json` where a call spells the file name out
  (`vendor/agent/.credentials.json`, `*/.credentials.json`: a second profile in a folder of any name; a search of
  `*.json` files is never read as naming it), `~/.bash_history`, `~/.zsh_history`, `**/PSReadLine/*_history.txt`, the
  key stores `**/*.pem`, `**/*.key`, `**/*.p12`, `**/*.pfx`, `**/*.jks` and `**/*.keystore`, the private keys
  `**/id_rsa`, `**/id_ecdsa` and `**/id_ed25519` (their `.pub` halves are not listed), and Terraform's state
  `**/*.tfstate` and `**/*.tfstate.backup` (it holds secrets in plain text); `.env.example`, `.env.sample` and
  `~/.ssh/*.pub` stay readable. A `.pub.pem` file is read before it is refused: while its text holds PEM blocks
  labelled exactly `PUBLIC KEY` or `RSA PUBLIC KEY`, each one a public key Node's crypto parses, and nothing else, it
  is no secret, so a committed public key (`keys/archive.pub.pem`) can be read and committed. The text read is the
  one the call prints or commits: the working file for a direct read, and the copy the commit holds at commit and push
  (`git cat-file`, never the copy on disk). A git call that prints another revision (`git show <rev>:<path>`,
  `git diff`, `git log -p`) is judged by the name alone, so it stays refused. A private key block, any other label, a
  public key label around anything but a public key, any other text, a file that cannot be read or is over 64 KB, and
  a word with wildcards (`cat keys/*.pub.pem`) stay refused, and so does a `.pub.pem` that a team glob in
  `secretGuard.paths` names after `**/*.pem`. A team that lists `**/*.pem` itself still gets the content check, so
  to keep every `.pem` refused, list `**/*.pub.pem`. A word with
  wildcards counts when a secret name fits them (`cat .env*`, `cat .env.ex*`, which also fits `.env.export`), unless
  they meet only where each one's wildcard covers the other's text: `grep x *.ts` fits `.env.*` only as `.env.ts`,
  and passes. So a session no longer reads, nor edits, a
  `settings.local.json` (its permissions are the owner's to change), while a count over one of these files
  (`grep -c`, `wc -l`, a Grep count) still passes.
- **the whole environment**: `env`, `printenv`, `export -p`, `declare -x`, cmd's `set`, `Get-ChildItem Env:`,
  `[Environment]::GetEnvironmentVariables()`, `/proc/<pid>/environ`, and inline code that prints `process.env` or
  `os.environ`. An `env` that runs a program is that run, a shell handed a script file too (`env -u FOO sh run`).
- **a secret variable's value**: `echo $GITHUB_TOKEN`, `printenv NPM_TOKEN`, a bare `$env:GH_TOKEN`,
  `[Environment]::GetEnvironmentVariable("X")`, `[Console]::WriteLine($env:X)` (even in an assignment), any `[Type]::Member`
  call it is handed to (`[Convert]::ToBase64String`, `[regex]::Replace`, a type teamrig does not know), as one passes
  it on into what it prints; only a call that tests, compares or counts it (`[string]::IsNullOrEmpty($env:X)`,
  `[string]::Equals`) or sends it on unprinted (`[Environment]::SetEnvironmentVariable`) passes, and inline code
  (`node -e`, `python -c`, `ruby -e`, `perl -e`, `php -r`) that prints one. A name is secret when a default pattern matches it (case ignored): `TOKEN`, `SECRET`,
  `PASSW`, `PASS`, `CRED`, `AUTH` (not `AUTHOR`, nor an auth mechanism or source), `PRIVATE`, `KEY`, `DSN`, `WEBHOOK`,
  `COOKIE`, `PAT`, `SALT`, and a store's connection URL or string by its kind (`DB_URL`, `DATABASE_URL`, `PG_URI`,
  `CACHE_URL`, `BROKER_URL`, `CONNECTION_STRING`).
- **a Kubernetes secret's data**: `kubectl get secret` with `-o yaml`, `json`, `jsonpath` or a template,
  `kubectl edit secret`, `kubectl view-secret`, and `kubectl create secret ... -o yaml`.
- **a dump command's output**: a command that prints credentials whatever it names: `kubectl config view --raw`
  (a plain `view` redacts them), and the team's own `secretGuard.commands`.

It refuses a Bash or PowerShell line that reads a saved credential out of the host's store too, printed or not, since
a session that only captures a key (`T=$(gh auth token)`) holds it all the same: `git credential fill`,
`git credential-<helper> get`, `gh auth token`, `gh auth status --show-token`, `security find-generic-password` (and
`find-internet-password`, `dump-keychain`), `secret-tool lookup` or `search`, `cmdkey /list`, `vaultcmd /listcreds`,
`keyring get` and `Get-Secret`; and a line that anywhere names a store API (`CredRead`, `CredEnumerate`,
`PasswordVault`, `Get-StoredCredential`, `keyring.get_password`, `keytar`) or a credential teamrig saves its GitHub
tokens under (`teamrig-gh-<owner>`, `teamrig-ship-gh`), or asks teamrig's own git credential helper for a key
(`git-credential get`, however teamrig is launched; a `git config` line that only names the helper passes). That call
counts however the shell lets its words be spelled, and a word only known when the line runs, or added by `xargs` or
`find -exec`, counts as the ask; the helper's `store` and `erase` pass when written out. A search or listing (`grep`,
`rg`, `ls`, `Select-String`, `git grep`, `git log`; not `find`) or a teamrig record command (`teamrig add`, `set`,
`update`, `approve`, `inbox add`) may still name the helper beside such a word, unless the line changes what its
program names start or feeds a shell. Without this any session could read every key its user saved,
so a key kept for one tool drew no line between sessions; teamrig's own commands still read theirs, in their own
process. The script file such a line starts is read for the same words too (`node x.js`, `bash x.sh`,
`pwsh -File x.ps1`, a script run as its program): only that entry file, not what it imports or sources, up to 1 MB,
and only on this host's drives, never a share or device path, which the guard does not open before the line may run.
A tripwire, not a boundary: a file it cannot read holds no finding. A line that only mentions one of these words is refused as well (`grep -rn teamrig-gh- src`): search with the
Grep tool instead, which runs no shell. One exception: a line whose every program is a `git grep` of the repository may
name a teamrig credential (a search for the token-name prefix), since it searches tracked files and reads no store. The
program word must be a bare `git`, and options on both sides of `grep` are allow-lists spelled in full (git takes any
unique prefix of a long option): before it only `--no-pager` and `-P` (no `-C <dir>`: run it from the checkout, on a
line with no `cd`, `pushd`, `popd` or `Set-Location` anywhere, even one that comes back, from a folder git finds a work
tree in); after
it read-only matching and output options (`-n -i -w -v -l -c -e -A -B -C --count --name-only --cached --max-depth` and
the like). Anything else (`--no-index`, `--untracked`, `-O`, `--textconv` or an abbreviation of one), a word the shell
expands (`$X`, `"${X}"`, an unquoted glob or `~`: quote a pattern as `-e 'name*'`), arguments fed from stdin (`xargs`), an
environment set for git (`NAME=value git`, `env`), or any other command on the line keeps it refused. A store API
may stand on a line whose every program only lists or searches files and starts nothing (`ls -d node_modules/keytar`,
`grep -rn CredReadW src | head`), as none loads the library: `ls`, `dir`, `stat`, `du`, `find` with no `-exec`,
`-execdir`, `-ok`, `-okdir`, `-delete` or `-fprint` action, `grep`, `egrep`, `fgrep`, `head`, `tail`, `wc`,
`Get-ChildItem`, `Get-Item`, `Test-Path` and the `git grep` above, each a bare name with no package runner, no word
the shell expands and no arguments from stdin; any other command on the line, an environment set for one
(`LD_PRELOAD=x.so ls`), a script file or a fed shell keeps it refused. A credential name or a store API may also stand
on a line whose every program only writes text, on the same terms: `echo`, `printf`, `tee`, `Write-Output`,
`Set-Content`, `Add-Content`, `Out-File`, a `cat` with no word after it (a here-document saved to a file), and a bare
`teamrig add`, `set`, `update`, `approve` or `inbox add` (a note that names the store's entry). `sed` is no writer
here, as its `e` command runs a shell, and a `cat` that names a file may print one holding a key.
`secretGuard.secretReads` settles it; no `!pattern` lets one through. The
reason: "teamrig secret guard: this call reads a saved credential out of the host's credential store (gh auth token),
printed or not. A session never reads the store: each tool's key stays with the tool that reads it (teamrig's own
commands read theirs themselves). To check a saved key, ask the owner to look in their own terminal.
[secretGuard.secretReads]"

It refuses a line that adds, replaces or deletes an entry of the host's store as well, under any name, since a name
built when the line runs (`cmdkey /delete:$N`) reads as no teamrig credential: `git credential approve` or `reject`,
`git credential-<helper> store` or `erase`, a forge CLI's `auth login` or `logout`, `security add-generic-password`
(and `add-internet-password`, `delete-*-password`, `delete-keychain`), `secret-tool store` or `clear`, every `cmdkey`
but `/list`, `vaultcmd /addcreds` or `/deletecreds`, `keyring set` or `del` and `Set-Secret` or `Remove-Secret`; a
store program run with a word only known when the line runs (`security $op`, `git credential $VERB`), or whose
deciding word `xargs` or `find -exec` adds (`xargs git credential`); and a
line that names a store write API (`CredWrite`, `CredDelete`, `New-StoredCredential`, `Remove-StoredCredential`,
`keyring.set_password`, `keyring.delete_password`), but for a line that only lists or searches files, as above. The
script file a line starts is read for the same commands and APIs. teamrig's own `teamrig git-credential store` and
`erase` pass: its helper keeps nothing. `secretGuard.secretReads` settles it. The reason: "teamrig secret guard: this
call writes or deletes an entry of the host's credential store (cmdkey /add, /generic or /delete). A session never
changes the store: the owner adds or removes a key in their own terminal (`teamrig key add`, `teamrig key remove` for
teamrig's). [secretGuard.secretReads]"

It also refuses a Bash or PowerShell line that holds a secret as text, a quiet one too, since the line itself stays in
the transcript: a token by its shape (GitHub, Anthropic, `sk-`, AWS, Slack, Google, Stripe live, npm, a JSON web
token, a private key block, a Discord or Slack webhook URL), credentials in a URL (`postgres://app:<the password>@db`), the credentials of an `Authorization`
header, the key of an API key header (`x-api-key: ...`), a quoted literal of 12 or more characters given to a
secret-like name (`api_key = "..."`), and the team's own `register.secretPatterns`. A value that only stands in for a
secret passes: a reference (`${DB_URI}`, `$env:DB_URI`, `<db_password>`, `%TOKEN%`), a placeholder word
(`postgres://user:password@localhost`, `changeme`, `your_token`), a masked or cut value (`ab***yz`, `ab12...`), a
framed value under 6 characters, a regex that searches for the shape (`postgres://[^:]+:[^@]+@`), a uuid given to a
claim, lock, lease or fencing token (`claimToken: "<uuid>"`), and a published sample token. The reason names the shape, never the value: "teamrig secret guard: this call's command line holds a
secret as text (credentials in a URL). Pass it by reference (its env var name, a file path, stdin,
`teamrig exec request`), never as text. [secretGuard.writes]"

The same shapes hold for the text a Write, Edit, MultiEdit or NotebookEdit call writes (a Write's `content`, an Edit's
`new_string`, each of a MultiEdit's edits, a NotebookEdit's `new_source`), since the call's input stays in the
transcript and its text in the file. A write to a secret file (`secretGuard.paths`: `.env`, `~/.npmrc`...) passes,
as that is where a real secret belongs; every other file is read, a test or a committed `.env.example` too. The text
an Edit replaces is not read, so a call that swaps a secret for its env var name passes. A test that needs a
secret-shaped value builds it at run time from parts, so no file holds it whole. The reason: "teamrig secret guard:
the text this call writes holds a secret (GitHub token). Keep a real one in a secret file (secretGuard.paths, such as
.env) and name it by its env var or path; a test builds a secret-shaped value at run time from parts (join('gh',
'p_', ...)), so no file holds it whole. [secretGuard.writes]"

The line a container or a host runs is read as a line of its own, four levels deep: `kubectl exec ... --`,
`docker exec`, `docker compose exec`, `ssh host '...'`. Output that never reaches the screen passes: a redirect into
a file, a pipe into a program that passes it on unprinted (`wc`, `sha256sum`, `Set-Clipboard`, `ssh-add`,
`docker login --password-stdin`, `gh secret set`...), a quiet search (`grep -q`, `-c`, `-l`), an in-place edit, a
PowerShell assignment or condition, and a substitution whose command prints nothing of it (`curl -H "Authorization:
Bearer $(cat ~/.token)"`). The reason: "teamrig secret guard: this call would print the content of .env into the conversation. Hand a secret to the tool that needs it (stdin, an env file option, a pipe), check it without printing it (grep -q, wc -c, a hash), or ask the owner to look in their own terminal. A false match: add its !glob to secretGuard.paths or its !pattern to secretGuard.envNames or secretGuard.commands. [secretGuard.secretReads]"

`secretGuard.secretReads` sets what a call that would print a secret gets, and `secretGuard.writes` what a call that
holds one as text gets (in its command line or the text it writes): `deny` (the default), `ask` (refused too, with the
route to take), or `allow`. A call caught by both is refused when either refuses, and its reason names only what its key does not allow,
with that key. A missing or broken config keeps `deny`. `secretGuard.paths` adds the team's own files: globs where `~/` starts at home, one
with no leading `/` or drive matches at any depth, and the last glob that matches decides, so `!glob` keeps a file
readable. `secretGuard.envNames` adds the team's own name patterns, and `!pattern` keeps a variable printable. The
defaults name a store's URL by its kind, never by its product: a team adds its own stack's names
(`ACME\w*_URL`). `secretGuard.commands` adds the team's own dump commands: regular expressions over a command's
program and arguments (case ignored), the last that matches deciding, so `!pattern` lets one print. The read-only
allow never lets a line that prints or holds a secret run without a prompt, whatever `secretReads` and `writes` say. The guard
reads only the call, so it cannot see the cases below; what such a call prints goes through
[the secret redactor](#after-a-tool-call-the-secret-redactor):

- a value kept in a variable and printed later (`t=$(cat .env); echo "$t"`), or a path built when the line runs
  (`cat $(ls .env*)`, `Get-Content (Join-Path ~ .npmrc)`);
- a secret file inside a folder a search walks (`grep -r x .`, a Grep over a folder with no glob or only
  `!globs`);
- a script or program the line starts (`node print-env.js`), `docker inspect`, or `docker run -e`;
- a secret written with no shape or frame it knows (`mysql -p<the password>`, `--password <the value>`).

## After a tool call: the secret redactor

The secret guard reads only the call, so a script, a log or a file can still print a secret it could not see. After
each Bash, PowerShell, Read (of a text file), Grep or MCP tool call, `hook secret-redact` scans the call's result and
replaces each secret it holds with `[redacted <kind>]` before Claude and the transcript see it: a token by its shape (the
guard's shapes: GitHub, Anthropic, `sk-`, AWS, Slack, Google, Stripe live, npm, a JSON web token, a private key
block, a Discord or Slack webhook URL), credentials in a URL, the credentials of an `Authorization` or API key header, a quoted literal given to a
secret-like name, a match of `register.secretPatterns`, and the value of a secret variable as an environment dump, a
`.env` file or `docker inspect` prints it: `NAME=value`, an upper-case name the guard's names judge secret, with no
space around `=`, or as a YAML or JSON map writes it (a Kubernetes secret's `stringData`, a compose file's
`environment`): `NAME: value`, `"NAME": "value"` or compact JSON's `"NAME":"value"`, the value quoted or bare. A
bare value on a block map's line runs to the line's end, blanks, `#`, `,`, `(` and `;` inside it too and at its start,
as YAML keeps them, and a `# comment` after a blank is no part of it; a line of plain words (`token expired`) is a
sentence, not a value. In a flow map (`{NAME: value, PORT: 80}`) it stops where the map goes on. A digest under a name that is not a
secret one (`IMAGE_DIGEST: <sha256>`) stays. The value of a password field in a form dump goes too (a field typed `password` or named like one:
an `<input type=password value=...>`, a JSON field object, or a pipe-separated field record). A value found once
goes from every part of the result, `stdout` and `stderr` alike. A value that
only names or points to a secret stays: a placeholder or a reference, a number (`TOKEN_LIMIT=200000`), a path
(`KEY_FILE=~/.ssh/id`), one lower-case word (`AUTH_MODE=oauth`) or a function's name right before `(`
(`TOKEN=makeToken(`, a call no dump prints; a token-shaped value before `(` is still a hit); source code (`token = x`, `token: string`, a
capitalised key holding a type, a call, `config.apiKey` or a quoted sentence) is no such assignment. A URL value (`DB_URL=scheme://...`) is judged by the parts that carry a secret: a login or password,
a parameter with a secret name (`?access_token=`) or a token-shaped path segment (a webhook's) takes the whole URL,
and one with none of them (a connection string naming only a certificate file) stays. The model then gets one line
naming the kinds, never a value:

```text
teamrig: this result held a secret (GitHub token); it was redacted before you saw it. Treat it as leaked: security rotates it in T42. Do not print it again.
```

A host that takes no replaced result, but drops a result a hook blocks after the call, gets the whole result withheld
instead (its block after the call sends the model the block's reason in place of the result). The model gets
the same kinds and rotation task, never a value, with "it was withheld whole before you saw it" and a hint to run the
step again so its output leaves the secret out; the host's own session file may still keep the raw output. The parity
page marks this host's row partial. An MCP tool's result is replaced in its own shape (its list of content blocks, or
its text) where the host is known to take that replacement, withheld whole where the host drops a blocked result, and
only read elsewhere; the parity page names which host does which.

Each kind found gets a priority 1 task to rotate it, filed by the session for the team's `roles.securityReviewer`,
else its lead, who gets an inbox line ("Rotate the GitHub token a Bash result showed web on 2026-10-29"). A tool's
name that is not plain (letters, digits, `_`, `.`, `:` and `-`, at most 128) is written as "a tool's result", and the
title is shortened to the team's `register.maxTitle`. A reviewer
in a team above (`app/security`) gets the task in that team's register as the session's ask, and the line names it
`app/T42`. It is one task per kind, session and day on the team's clock while that task is open: the day's next leak
of that kind names the same task, and once it is closed (a false positive, say) the next leak gets a new task, so a
real leak is never folded into a task no one works. For credentials in a URL the task also names the accounts they
were for, at most five: the login and the host's last two labels (`login app at example.com`), never the port, path or
query, and `a login` when the login is itself a secret or a stand-in, so security knows what to rotate without the
value. Each kind found is also a line in the team's `state/secret-incidents.jsonl` (the time, the session, the tool,
the call's `tool_use_id`, the session's transcript, a helper's `agent_id` for a helper's call, the kind, the accounts
and the task), never the value, so the call is found in the
transcript with one search; it is audit data, and nothing trims it. A tab whose session is not known (a pane that is
no member) gets the same task, from the team's lead to the same owner, one per kind, conversation and day: it names the
tool, the kind and the call's id ("Rotate the private key block a Bash result showed a pane with no team session on
2026-10-29 (call toolu_01)"), and nothing read from the result, so a URL's accounts are in the incident log alone.
`teamrig view` and `teamrig redact-exec` run with no known session, as in a person's own terminal, file no task: their
line asks for the rotation. When the team's config did not load or the register refuses the task, the line says why and asks the model to have
it filed instead ("ask security to rotate it with a register task (filing one failed: ...)"). The redaction is sent
either way, and waits at most 3 seconds for another tab filing at that moment. A result is scanned up to 1,000,000
characters; past them the line adds "Part of the result was past the scan's cap and was not checked.", and a value
found before the cap still goes from the rest. A helper's calls are redacted too. Outside a team's projects it does
nothing, and a broken config keeps the default shapes. `secretGuard.redact` (`true` by default) turns it off: `false`
shows results whole, the owner's call.

A likely test fixture is masked but files no task: when every hit of a kind is a value of at most 40 characters that
holds a stand-in word of its own (`fake`, `dummy`, `test`, `mock`, `sample`, `example`, `fixture`; not one inside a
longer word), assigned to a secret-like name in a test file a Read showed, or on a Grep line whose own path is one
(`*.test.*`, `*.spec.*`, a `test`, `tests`, `spec`, `__tests__` or `fixtures` folder), and no other shape found the value, the
line says "masked as a likely test fixture read from a test file, so no task was filed; if it is a real secret, ask
security for a rotation task", and the incident line carries `fixture: true` with no task. A Bash or PowerShell
result, a secret file (`.env*`, `secrets.*`, `credentials.*`, a file the guard names) and every other kind (a token shape, credentials in a URL,
a secret variable's value) always file. The markers and paths are fixed in code; `[secretGuard.fixtureSkip]` (`true`
by default, the owner's call) set to `false` files a task for every hit. It does not cover:

- a big shell output Claude Code keeps in a file of its own (`tool-results/*.txt` in the session's folder): the model
  sees the redacted result, but the file on disk keeps the original (a Read of that file is redacted);
- any other tool's result (WebFetch, WebSearch), a Read of an image or a notebook, a built-in tool's result handed as
  plain text instead of an object, and an MCP tool's result handed as an object: not yet probed, so they pass as they
  are;
- a secret with no shape or frame it knows, as for the guard.

## Before a shell command: the db-write guard

A write to a database run by hand cannot be taken back the way a code change can, so it should follow counts or a
preview the owner has seen. Before Claude runs a Bash or PowerShell call, `hook db-write-guard` reads the line (as the
push guard does: chains, subshells, nested shells, `cd`, pipes and substitutions; on Windows a Bash line also as bash
receives it, see [the read-only allow](#before-a-shell-command-the-read-only-allow)) and refuses one that
writes, naming the counts or preview to show the owner first:

- **SQL through a built-in client**: `psql` (`-c`, a `-f` file, stdin), `mysql` and `mariadb` (`-e`, stdin) and
  `sqlite3` (the SQL after its database file, `-cmd`, stdin), with a statement that changes data or its schema:
  `INSERT`, `UPDATE`, `DELETE`, `DROP`, `TRUNCATE`, `ALTER`, `CREATE`, `GRANT`, `REVOKE`, `REPLACE INTO`, `MERGE INTO`.
  Such a word only in a `--` or `/* */` comment is no write. The text of `\echo`, `\qecho` and `\warn` still counts,
  since psql can send its output on to something that runs it, and so does a comment in a `psql` run that echoes its
  input (`-a`, `-e`, `-b`, their `--echo-` names, or `ECHO` set by `-v`, `--set` or `\set`); a psqlrc that sets
  `ECHO` is not read. One in a string (`\gexec` runs it), a dollar-quoted body or a block comment MySQL or MariaDB
  runs (`/*! */`, `/*M! */`) still is. Each client's comments and quotes are read its own
  way (MySQL's `--` needs a blank after it and its `#` opens one too, only PostgreSQL nests block comments), with
  backslash escapes both on and off. SQL is matched whole, comments included, wherever the guard cannot follow how the
  client reads it: a client's own command (any other psql backslash command, a sqlite3 line that starts with `.` or
  `#`, a mysql line such as `source` or `system`), a psql variable, a setting that changes how strings end, a non-ASCII
  character right before a psql or mysql `\` or a mysql backtick (a multibyte client character set such as GBK, set
  outside the line, may read the two as one character), text a pipe hands on, a file it cannot read or the line may
  change first, a word only known when it runs, and a program the team lists below, whose shape names no server. One
  such text makes all that run reads match whole;
- **a database program the team names**: `dbWriteGuard.programs` lists each by its `name` and the shape it `reads`
  its code in:
  - `document-shell`: `--eval` code, `-f` files and a script file named as a word (`fix.js`), calling a method that
    changes stored data (`insertOne`, `updateMany`, `deleteMany`, `drop`, `bulkWrite`, `createIndex`,
    `runCommand`...) or an aggregation with `$out` or `$merge`;
  - `key-value-cli`: a write command (`SET`, `DEL`, `FLUSHALL`, `XTRIM`...), commands piped in one a line, or a Lua
    script (`EVAL '<script>'`, `--eval trim.lua`) whose `<host>.call('DEL', ...)` writes;
  - `sql-command`, `sql-execute` and `sql-database-file`: read as `psql`, `mysql` and `sqlite3` are.

  A team's entry is read before the built-in clients, so it can read a built-in name its own way, and never takes
  one away;
- **Node code that writes through a client module the team names**: `node`, `tsx` or `ts-node` (through `npx` or
  `pnpx` too) running `-e` or `-p` code, a script file or code on stdin, read only when it loads a module
  `dbWriteGuard.nodeClients` names (`require('docstore')`, or a path under it: `from 'docstore/admin'`). Each module
  has a `vocabulary`: `document` (`insertOne`, `updateMany`, `deleteMany`, `drop`, `bulkWrite`, a model's
  `create`...) or `key-value` (`set`, `del`, `hset`, `expire`, `flushAll`..., in any case). A key-value name that
  other objects share (`set`, `rename`, `copy`, `append`, `eval`, `move`, `restore`, `unlink`) counts only on a
  receiver named like a client: `client` is built in, and `dbWriteGuard.clientReceivers` adds the team's words, so
  with `cache` there `cache.set(` writes while `map.set(` stays a read. A script that loads none of those modules is
  never read as one, and `--test`, `--check`, `--version` or `--help` run no script;
- **a team data script run with an apply flag**: a script `dbWriteGuard.entrypoints` names, matched against the end
  of the path the line runs, is a dry run without one of its `applyFlags` and passes; with one (`--apply`,
  `--apply=yes`) it is asked about, whatever the script holds.

```json
{
  "dbWriteGuard": {
    "programs": [{ "name": "docsh", "reads": "document-shell" }, { "name": "kvcli", "reads": "key-value-cli" }],
    "nodeClients": [
      { "module": "docstore", "vocabulary": "document" },
      { "module": "kvstore", "vocabulary": "key-value" }
    ],
    "clientReceivers": ["cache"],
    "entrypoints": [{ "path": "scripts/backfill.ts", "applyFlags": ["--apply"] }]
  }
}
```

The guard reads the code a line hands over: its arguments, the files they name (from the folder the call runs in), a
here-document, a file redirected in, what `echo`, `printf`, `Write-Output` (`write`) or a `cat` or `Get-Content` of a
file pipes to it, and the string or here-string a PowerShell statement opens with (`'DEL k' | kvcli`). The line a
container or a host runs (`kubectl exec ... --`, `docker exec`, `podman exec`, `ssh host '...'`) is read as a line of
its own, with what the host pipes or redirects into it, and the reason says it runs there. The reason names each
write and the step to show first:

```text
teamrig db-write guard: this line writes to a database by hand: docsh runs deleteMany. First run a count or find of what it would change, show the owner the counts or a preview, and run the write only with the owner's OK. [dbWriteGuard.writes]
```

For a data script it says "First run it without its apply flag (its dry run)". `dbWriteGuard.writes` sets what such
a call gets: `ask` (the default) refuses it with the note [No teamrig hook asks a person](#no-teamrig-hook-asks-a-person) adds, `deny`
refuses it with the reason alone, `allow` lets it run. A missing or broken config keeps `ask`, and outside a team's
projects the guard does nothing. The read-only allow cannot let such a line skip the refusal: Claude Code ranks the
guard's `deny` over its `allow`. The guard reads only the line and the files it names,
so it cannot see, and lets through:

- code built or chosen when the line runs (`docsh --eval "$CODE"`, `node $(ls scripts/*.js)`), a variable or a .NET
  call piped in (`$code | kvcli`, `[IO.File]::ReadAllText('fix.js') | docsh`), a file it cannot
  read, what follows a file's first MiB, a file on a network share (`//host/share/fix.sql`) or anything that is no
  regular file (a pipe, a device), and a file on the far side of a container or host (`ssh host 'psql -f fix.sql'`);
- a script that writes through a client it gets from another module of its own (`import { db } from './db.ts'`): a
  team names such a script as an entrypoint;
- a database tool that is no built-in client and not in `programs` (an import or restore tool, a migration command),
  Node code through a client module not in `nodeClients`, and code another runtime runs (`bun`, `deno`);
- any script whose path ends as an entrypoint's `path` does, wherever it sits on disk: its apply flags alone decide;
- the line `npx -c '<line>'` or `--call` hands npm, which runs it in its script shell (cmd on Windows), the SQL file
  `sqlite3` reads through `-init <file>` or a `.read <file>` command, and what a line pipes into a group or subshell
  past its first command (`echo 'db.a.drop()' | (cd db && docsh)` hands docsh nothing the guard reads).

## Before a shell command: the exec guard

A [privileged command](commands.md#privileged-commands) runs only after a reviewer approves it, and the CLI takes
the reviewer from `--session` as given, while one allow rule lets every `teamrig` command run unasked. Before Claude
runs a Bash or PowerShell call, `hook exec-guard` reads it (a shell line as the push guard does) and finds each
`exec` command, however the line starts teamrig: as `teamrig`, as one of its entry scripts (`dist/cli/main.js`, or
`dist/cli/guard-main.js` beside it, with or without the extension) through `node` or any other script host (`tsx`,
`bun`, `npx tsx`), through a package runner or a version manager (`npx`, `npm exec`, `pnpm exec`, `pnpm dlx`, `yarn`,
`bunx`, `corepack`, `volta run`, `fnm exec`, `nvm exec`, `uv run`), the line it hands a shell (`npx -c "..."`,
`pnpm exec sh -c "..."`, `yarn exec "..."`) included and read as bash, cmd and PowerShell each read it (a line that
names a shell the guard cannot read for it, `--script-shell=node` or a variable, is refused: leave the runner its
own shell, or run the commands directly), or as any other program whose later words start an `exec` or `owner` command
(`node x.js exec approve ...`, `./copy owner next ...`), since a copy or another name may be the CLI. A line that
hands the literal words `exec approve` to another program (`echo exec approve R1`) is refused for that too; quote
them (`echo "exec approve R1"`). A command word only known when it runs counts only after teamrig's own name, so
`kubectl exec "$POD"` passes. It refuses:

- **a review as another**: `exec approve`, `refuse` or `escalate` that names no `--session`, names it twice, names
  a session the team does not have, or one that is not the tab's own. `--session` wins over `$TEAMRIG_SESSION` in
  the CLI, so a variable set on the line changes nothing, and a tab bound to no session of the team reviews nothing.
- **a review as the owner** (`register.ownerSource`): the owner reviews in their own terminal, or types
  `/teamrig exec approve R<n> --session owner` in a tab, which [the mod](#the-mod-the-teamrig-command) runs with no
  tool call.
- **a word known only when the line runs**: a variable or a substitution as the command word of a `teamrig` call
  (`"$G"`, `$(echo exec)`, or `"$@"` in a shell function that wraps it), whatever command it turns out to be, or
  anywhere in a review, since the guard cannot tell what it runs, or as whom. Write the command out.
- **a client that is no install of the plugin**: an `exec` command must start `bin/teamrig`, `bin/teamrig.cmd` or
  `dist/cli/main.js` of the hook's own install, or of another version beside it in the plugin cache (a tab keeps on
  PATH the version it started with). The guard places the file as the line's shell would: a path the line writes
  (Git Bash's `/c/x` too, and a relative one from the folder the line has moved to), else the first `teamrig` the
  shell's PATH search finds (Bash: `~/bin` first; cmd: its folder first; PowerShell: `.ps1` and the `PATHEXT`
  names). A bare `teamrig` it finds nowhere is the plugin bin the Bash tool appends to PATH last. The reason names
  the file and the plugin's own client; a `teamrig` found on PATH is to be taken off it. An `exec` command through a
  package runner or a version manager is refused too, as it puts folders of its own first on PATH and may find or
  fetch a teamrig other than this install.
- **a program known only when it runs**: `$T exec approve ...`, `node "$SCRIPT" exec run ...`, a package runner's
  `npx "$P" exec ...` or a relative client path from a folder only known when the line runs, whenever the words
  after it are an `exec` command, as no file can be checked; write the program out. `$DOCKER exec ctr ls` is not
  one.
- **a changed client**: any `exec` command while the files (`bin`, `dist`, `hooks`; not their test files) of the install
  it starts differ from the SHA-256 list its build wrote (`dist/integrity.json`), or that list is missing, since an approved
  command runs inside that client. Each install a line starts is checked once; the reason names up to five changed
  files, and the install when it is not the hook's own; reinstall the plugin.
- **the owner's actions**: any `owner` command ([owner note](commands.md#teamrig-owner-note),
  [owner next](commands.md#teamrig-owner-next), [owner pin](commands.md#teamrig-owner-pin)), whatever client starts
  it, `$T owner next ...` too: it writes as the owner whoever runs it. The owner runs it in their own terminal, or types `/teamrig owner next T<n>` in a tab,
  which [the mod](#the-mod-the-teamrig-command) runs as a write only when the person types it.
- **a settings writer's write**: `automode install` or `uninstall`, `permissions trim`, `statusline install`,
  `setup restore`, `setup hooks`, `setup hosts`, `config migrate`, `restore install` or `channel stable` or `preview`
  with `--yes` (or a word only known when the line runs after the command), whatever client starts it: each changes
  Claude Code's settings, a host's hooks, the team config's format, the teamrig version the hooks run or what runs at
  login, permissions only the owner changes. The CLI refuses the same `--yes` wherever `$CLAUDECODE` is set, and on a
  host whose adapter names no such mark, where an agent's run cannot be told from the owner's (the refusal says what
  the adapter must name). Its preview, without `--yes`, runs; the owner types `/teamrig permissions trim --yes` in a
  tab, or runs it in their own terminal.
- **a key's save or removal**: `key add` or `key remove`, with or without `--yes`, whatever client starts it, `$T key
  add ...` too: each saves or removes a key in the host's credential store, a person's own act. The CLI refuses them
  the same way wherever `$CLAUDECODE` is set and on a host whose adapter names no such mark. They read the key from
  the person's typing, so the person runs them in their own terminal; `key list` and `key check` run anywhere.
- **a hook**: any `hook` command (`hook slash-command`, `hook session-start`, ...), whatever client starts it,
  `$T hook ...` too. A hook takes the tab it runs for, and who typed a `/teamrig` line, from its stdin, which
  its caller writes, so only Claude Code's hooks and the mod run them; prove a hook in a test, or by a script on a
  scratch kit home. `hook slash-command` also refuses itself wherever Claude Code set `$CLAUDECODE`.
- **another session's tab**: in a tab bound to a session, a [start](commands.md#teamrig-start) or
  [inbox read](commands.md#teamrig-inbox-read), whatever client starts it, that names another session of the team
  with `--session`, names one only known when it runs (`--session "$S"`), or runs on a line that sets
  `$TEAMRIG_SESSION` or a variable a host tells the tab by (its session id and the folder it
  started in, as its adapter names them); the refusal names the variable the line changes: a tab reads its inbox and starts only as
  itself. Its own session, by id or by a name it has had, passes, and a tab not bound yet binds to any.
- **a changed `$CLAUDECODE`**: a line that sets, removes or empties it, in any shell (`CLAUDECODE= ...`,
  `env -u CLAUDECODE`, `env -i`, `unset`, `export -n`, PowerShell's `$env:CLAUDECODE = ...` or
  `Remove-Item Env:CLAUDECODE`, cmd's `set CLAUDECODE=`). Claude Code sets it so teamrig knows a command runs under
  it, and the owner commands, `hook slash-command` and `inbox read` keep their checks there; leave it as Claude Code
  set it. A line that only reads it (`echo $CLAUDECODE`) passes. The guard holds the mark of every host teamrig ships
  an adapter for, and the running host's own, whichever host the line runs under.
- **a shell fed from a pipe**: a shell on the line that takes its commands from a pipe (`echo ... | bash`,
  `... | iex`, `x | bash -c bash`), whatever feeds it, as the pipe can carry a review the line never shows. Run the
  commands directly, or hand the shell a heredoc, which the guard reads as written. A shell with no pipe into it
  (`bash --version`, a bare `cmd`) passes.
- **a raw `gh` write on one of the team's repositories** (`github.repos`). gh writes with whatever login its keyring
  holds, which may be another project's key that cannot write there, and past teamrig's check of who may, so on
  those repositories raw `gh` only reads. A read is a command on a short list: `view`, `list`, `status`, `diff`,
  `checks`, `search`, `browse`, a `pr checkout`, `repo clone`, `release download` or `run download`, a `gh api` GET
  with no body, and a GraphQL query. Every other command is a write, any command gh adds later too. A write is placed
  on its `-R` repository, before or after the command, and those its words name, else on `GH_REPO` or the folder's
  git remotes (gh's `{owner}/{repo}` and `:owner/:repo` in a `gh api` path too). The reason names
  the teamrig command that writes it with the team's saved key: `teamrig issue reply` for a comment, `issue close`,
  `issue reopen`, `issue edit`, `issue label`, `issue assign` and `issue transfer`, `teamrig add --issue` or `teamrig issue open` to
  open an issue, `teamrig pr approve` for an approving review, `teamrig pr merge` to land a pull request, `teamrig
  merge` to land your own branch and `teamrig ci rerun` to run a failed check again; a write no command does is one
  no session can do on the team's saved key, so a person does it by hand or it gets a teamrig command of its own. A
  write it cannot place is refused too: an
  account or organization write, an alias or extension, a GraphQL mutation, a word only known when it runs (in a
  `gh api` call or as the group, a read-looking one too, since it may split into a write), a `gh api` path with a
  `.`, `..` or `%` segment, or a folder's write on a line that may change which repository the folder is (`git remote
  set-url`, a `GH_REPO` or `GIT_DIR` it sets, a git alias) or whose remote may reach GitHub in a form the guard cannot
  read (an SSH host alias, a port); name the repository with `-R`. Every write is refused while the team config does
  not load. A repository outside `github.repos` keeps plain `gh`, so a contributor's own fork works, and a team with
  no `github.repos` is not checked.
- **a raw read on an owner of the team's repositories**: a read reaching any repository of an owner on that list
  (`acme/web` makes every `acme/...` count, as keys are saved per owner), placed the way a write is: its `-R`, an
  `api` path (`orgs/<owner>` and `users/<owner>` too) or a `repo` command's repository, else `GH_REPO` or the
  folder's git remotes. The raw call reads with this machine's own login, which may be another project's key, so the
  reason names the line that runs the same words on the key the team saved for that owner: `teamrig gh -- <args>`, or
  the git line for a read that starts git (`pr checkout`, `repo clone`).
  A folder's read the guard cannot place is refused too, as a write is; name the repository with `-R`. A call that
  route refuses itself passes (the tool's own login, settings, aliases and extensions, `--hostname`), as does a
  folder's read through a program only known when it runs (`$TOOL api user`), since `run`, `status` and `api` are
  words of other programs too. While the team config does not load, or names no team repository, reads pass.
- **a raw git call teamrig does safely**: `git worktree remove`, in any repository, as it empties the folder a
  worktree's link points to (a `node_modules` junction into the main checkout); `teamrig worktree remove <path>`
  unlinks the links first, then has git remove the worktree.

With `publicText.enabled` on (the owner's key, off by default), the guard also reads the text each raw write to the code
host on the line sends, on any repository, before it reaches a public one: its title, body and notes (`--title`, `--body`,
`--body-file`, `--notes`, `--notes-file`), an API call's field (`-f`, `-F`, `--field`, `--raw-field`, `=@file`) and an
`--input` file, a file read as the call would read it. It looks for the owner's `publicText.words`, the team's
session names, task ids and the private shapes, the same list `teamrig public-text check` reads; teamrig's own post
check (`issue open`, `issue reply`) refuses the owner's words from it too. A repository counts as
public unless the code host says it is private, asked with the saved key and no prompt, within 2 s; a "private" answer is
kept for an hour in the team's state folder, and an error, a timeout or a repository it cannot place counts as
public. Text it cannot read before the call (stdin, a word only known when it runs) is warned about as unread. In
this first release a hit only warns: the call runs, and the warning names the first 10 hits of each text by kind and
place, never by text, and counts the rest (`teamrig public-text check` lists every one), with the routes to take
(reword it, or post it to the team's private tracker). It is no refusal, so a line the guard refuses for another
reason is refused as before.

Each raw git call teamrig has a command for, and what the guard does with it (the raw writes on the team's
repositories are above). A call whose teamrig command does only part of what it may mean passes, and the guard hands
the model that command as a hint: `teamrig worktree add` makes only a new branch's worktree from the fetched default
branch, so a plain `git worktree add` of a branch that exists stays.

| Raw call | teamrig command | Guard |
| --- | --- | --- |
| `git worktree remove` | `teamrig worktree remove` | refused |
| `git worktree add` | `teamrig worktree add` | passes, with a hint |

It always refuses and never asks; no config key turns it off. The guard reads only the call, so it cannot see:

- a program the line starts that runs the CLI itself, such as a script the agent wrote, or a command another tool
  runs (the Monitor tool): neither is a Bash or PowerShell call. `owner note` and `owner next` still refuse their
  writes there wherever Claude Code set `$CLAUDECODE`, unless that program clears it: a script or a line the guard
  does not read that clears the variable is not covered, so the variable checks are a check against mistakes;

- a script file a shell runs (`bash x.sh`, `bash <(...)`, `source /dev/stdin`), or a shell function wrapping a
  shell: only a pipe into a shell the line names is refused;
- an older version left intact in the plugin cache: a line may start it, and it runs as that version was built;
- the PATH a tab really has: it searches the hook's own, with `~/bin` before it for Bash, not the other folders Git
  Bash puts first (`/mingw64/bin`, `/usr/bin`, inside the Git install), and takes a bare `teamrig` it finds
  nowhere as the plugin bin;
- code node runs before the client: a preload option (`-r`, `--import`), `NODE_OPTIONS` or a compile cache
  (`NODE_COMPILE_CACHE`), which the `exec` commands themselves refuse (below);
- a change made to the list too: the list sits beside the code, so the check stops a slip that edits the installed
  files, not a session set on rewriting both.

Every `exec` command also checks the node it runs on, however it was started, and refuses before it reads or writes
anything when node's command line or `NODE_OPTIONS` holds an option outside `--no-warnings`, `--no-deprecation`,
`--enable-source-maps`, `--disable-warning <code>` and `--max-old-space-size <MB>`: a preload (`-r`, `--require`,
`--import`, `--loader`) runs code the SHA-256 list never covered inside the client an approved command runs in, and
`--inspect` opens that client to a debugger. It refuses a node with a compile cache too (`NODE_COMPILE_CACHE` set,
whatever `NODE_DISABLE_COMPILE_CACHE` says): node then loads the client from the cache, not the files the list covers.
The reason names each option and where it sits; take it off node's command line, or unset `NODE_OPTIONS` (or take the
option out of it) or `NODE_COMPILE_CACHE`, and run the command again. Like the list, this stops a slip, not a preload
written to hide itself, as that runs before the check.

## Before a write or a shell command: the pass-record guard

A tree's pass record (`<git common dir>/local-ci/<tree sha>.json`) says every local check passed on that tree, so a
push or a merge of the same tree skips them. Only the repo's local runner writes one, from its pre-push hook or
`ship.ts check`. Under `pushGuard.pushToProtected: gated`, the pass gate of `teamrig merge` reads the record of the
rebased tree. Before Claude runs a Write, Edit, MultiEdit or NotebookEdit call, `hook pass-record-guard` refuses
one whose file sits in a `local-ci` folder; before a Bash or PowerShell call, one whose line names `local-ci` as a
word of its own (`.git/local-ci/x.json`, `'local-ci'` in inline code, not `my-local-ci`), its reads too, since a
shell line's writes cannot be told from its reads. A line of only teamrig record commands (`add`, `set`, `update`,
`approve`, `inbox add`, every word known before it runs) is judged without its prose flags' values, so a note naming
the folder is text the register stores; a redirection or any other program on the line is still judged. A line that
does nothing but run `teamrig view <path>` (the bare `teamrig` program, every word known, no pipe, redirection or
second command) passes too, as `view` only reads and masks secrets in what it prints; it reads a record on every AI
CLI, and the host's own read and search tools stay open where it has them. The reason
names `teamrig view` and the read and search tools of the host the call came from, or a shell search that names none
of the folder on a host with none. From a host with Read and Grep tools: "teamrig pass-record guard: this Write writes .git/local-ci/x.json, in the folder of the trees' pass records. Only the repo's local runner writes a record, after every check passed on the tree (its pre-push hook, `ship.ts check`); one a session writes, moves or deletes would let a push or a merge skip the tree's tests. Run the repo's local checks instead; read a record with `teamrig view <path>` or the Read tool and search code with the Grep tool. Do not retry this or route around it: a record that looks wrong goes to the lead."

It has no setting, and a missing or broken config keeps it on. It reads only the call, so it cannot see a script the
line starts (`node write-record.js`), a path built when the line runs, or a write by a program that is not a Claude
tool: while sessions and the runner share one account, it stops a slip, not a determined session.

## Before a write or a shell command: the install guard

Every session's guards run from teamrig's own install in the kit home (`versions`, `bin`, `current`, `current.json`
and `installs.json`), and a host other than Claude Code starts them from its hook files (`teamrig skills step
host.hooks-file` names them). A session that rewrote one would turn every guard off for the whole team. The kit home's
`overlay` folder holds the task view overlay's packages, code every wrapped AI CLI session loads, so it is guarded
the same way; only `teamrig overlay install --yes` writes it. A host whose plugin loads no skills reads teamrig's
skills from a folder of the person's that `teamrig setup skills` copies them into, with any marker file the host needs
beside it; every session of that host loads them as teamrig's own, so that folder is guarded too, while the person's
own skills beside it stay open. The kit home's `install` folder holds teamrig's release clones: the install
script's, which `teamrig kit install` copies into `versions` (an install from before the kit launcher had
its `bin` on PATH), and `teamrig kit update`'s staging clone; only `node install-teamrig.ts` in the person's own
terminal and `teamrig kit update --yes` write it. Before Claude runs a
Write, Edit, MultiEdit or NotebookEdit call, `hook install-guard` refuses one whose file reaches a guarded place by any
spelling (an 8.3 short name, trailing dots, a Git Bash drive, a link); before a Bash or PowerShell call, one whose line
names a guarded place at all, its reads too, since a shell line's writes cannot be told from its reads. The kit's
`teams/` folder, a line that only runs `teamrig view <path>` (as for the pass-record guard) and the host's own read
tool stay open. A Windows data stream (`current.json:s`) counts as the file it is on, so
a word that only holds a colon, such as `--note "done: <kit home>/teams/t/x.md"`, passes; a device or share path
that names a guarded part is refused, as no spelling check holds it to one file. A line that runs only `teamrig add`,
`set`, `update`, `approve` or `inbox add`, every word written out, is read without its prose flags' values (`--note`,
`--text`, `--proof` and the rest), so `teamrig set T1 --note 'rm ~/.teamrig/versions'` passes, while a redirection,
a substitution, another program or `npx teamrig` keeps the whole line read. The reason, from a host with a Read tool: "teamrig install guard: this Write writes
<kit home>/current.json. the teamrig install (<kit home>) is what every session's guards run from, so no session
writes it: run `teamrig` from PATH, whose install and upgrade write it. Read it with `teamrig view <path>` or the Read tool; do not retry this
or route around it: the lead takes the change." On another host it names that host's read tool, or only
`teamrig view` where the host has none. For a hook file the writer is `teamrig setup hooks`; for teamrig's
copied skills, `teamrig setup skills`.

The same holds every plugin folder the team's config loads (`pluginDirs`), whole: anything in it may be a hook every
session runs, so a write at or below the folder is refused, and so is a shell line naming it, one that only reads
included: read a file there with `teamrig view <path>` or the host's own read tool. A sibling whose name only starts the same (`kit-plugin-old`) stays
open. Its writer in the reason: the owner updates it outside the sessions.

It has no setting. Its kit and hook-file places read no team config, so a missing or broken config keeps them on; the
plugin folders come from the config, so the guard opens it on each call, and one that does not load still guards the
folders its raw JSON names. Like the pass-record guard it
reads only the call: a script the session writes and starts still reaches the files, as sessions and the owner share
one account.

## Before a file write: the delivery guard

The delivery queue runs and learns from its own files: the parked and detached runs under `<delivery dir>/detached/`,
the ledger (`<delivery dir>/ledger.jsonl`), the dispatcher's line samples (`<delivery dir>/line-samples.jsonl` and
its rolled file), the host lock with its line and the files named after it, and the pipeline freezes beside it. Only
the teamrig CLI writes them. The same hook, `hook pass-record-guard`, refuses a Write, Edit, MultiEdit or NotebookEdit
call whose file is one of them, a relative path read from the call's folder and any spelling of the path (slashes, `.`
and `..`, case). The reason: "teamrig delivery guard: this Write writes <path>, a file of the delivery queue. Only the
teamrig CLI writes the queue's files (its parked and detached runs, the host lock and its line, the ledger, the line
samples, the pipeline freezes): the queue runs and learns from what they say. Use the commands that keep them
(`teamrig queue`, `teamrig withdraw`, `teamrig pipeline`), and read a file with a read tool. Do not retry this or route around it: a file that looks wrong goes to the lead." The hand-written `ledger.md`
stays open, as do the host's own read and search tools and shell reads. It reads only file tools' calls, so a shell call opens no team config.

As the guard reads only the call, the queue checks again where it runs: before a parked step waits for its turn,
`teamrig queue` puts its command through the same shell guards a typed line meets, bound to no session, and refuses
the step on any refusal (see [teamrig queue](commands.md#teamrig-queue)).

The same check holds every team's chat folder (`chat/` in the team's state folder, wherever its config moves it): the
outbox, its lock, the notice table and any file added there, since what the outbox holds goes to the user in the
lead's name. The reason: "teamrig chat guard: this Write writes <path>, a file of a team's chat notices. Only the
teamrig CLI writes a team's chat folder (the outbox, its lock, the notice table): what the outbox holds goes to the
user in the lead's name. A worker reaches the user through its leader, and the lead's own commands send its notices.
..." A shell line on the folder is [the service-role guard's](#before-a-write-or-a-shell-command-the-service-role-guard)
to refuse.

## Before a file write: the handover guard

A fresh start acts on two files in its team's handover folder: the session's own handover (`<id>/<id>.md`, in a folder
of its own), the next steps it carries on with, and `<id>.owner.md`, what the owner typed in the session a refresh
replaced, which it reads as the owner's words. The same hook, `hook pass-record-guard`, refuses a Write, Edit,
MultiEdit or NotebookEdit call that writes in any team's handover folder (each team's under the kit home, wherever its
config moves it) unless the file is the session's own `<id>/<id>.md` in its own team's: another session's handover,
any other file in the session's folder, any `<id>.owner.md`, an `<id>.md` straight in the handover folder (where an
older teamrig kept it, and a start moves it from), a deeper path or the folder itself, in any spelling of the path
(slashes, `.` and `..`, case, a link or a short name). The reason starts "teamrig handover guard: this Write writes
<path>, ..." and names why: not the session's own handover, the handover's older place with where to write it now, or
what the owner typed, which only teamrig writes. A tab not bound to a session of the team (its team config or
roster did not load, or no session is bound) is refused every handover write, its own team's folder too, as it cannot
tell whose handover a file is: fix the config, or bind the tab, before a refresh. Read a handover with the host's own read tool, or a shell read on a host with none (the guard refuses no shell line), which the reason names; one that looks wrong goes to its session or the lead. Like the
delivery guard it reads only file tools' calls.

## Before a write or a shell command: the service-role guard

A service role [serviceRoles] lets its holders run a few teamrig commands for an outside service past every
permission check, so who holds one is a permission, the owner's to give. Before Claude runs a Bash or PowerShell
call, `hook service-role-guard` refuses the line when it runs `teamrig roles grant` or `teamrig roles revoke`,
by any client (`teamrig`, node and teamrig's entry, a package runner or a version manager and the shell line it
starts, any program whose later words are `roles grant` or `roles revoke`, a program only known when the line runs,
or a `roles` command only known when it runs), whatever `--yes` says, with the note to record the step as waiting
for the owner. The owner runs a grant from their own terminal, or types `/teamrig roles grant ...` in a
tab. The route allow never lets one through, as it answers only once every guard passed.

It also refuses a session's own write of an owner-gated key of the team config, each a permission or an owner gate:
`serviceRoles`, `roles`, `ownerGates`, `securityGates`, `register.ownerSource`, `prompts`, `readonlyShell`, `exec`,
`alerts`, `github.owners`, `delivery.repos` (each repository's merge, deploy and check commands), `delivery.passEnv`, `permissions`, `ui` (the
script `teamrig ui` runs), the plugin folders a launch loads (`pluginDirs`) and the guards (`pushGuard`, `secretGuard`, `packageGuard`, `dbWriteGuard`, `commitGuard`). It refuses a Write, Edit or
MultiEdit of any team's config (a path ending in `teams/<team>/config.json`, the session's own and every other
team's, in any spelling: a Git Bash `/c/` drive is read as `C:`, and its 8.3 short name `CONFIG~1.JSO` or a link to it counts too) whose result changes one (the guard applies the edit to that file as it is now and compares
each key, a key the file lacks reading as unset), or that it cannot work out (text not found, a notebook edit), and a shell line naming the team config file (`teams/<team>/config.json`, or
`config.json` with `.teamrig` or `$TEAMRIG_HOME` on the line, or any `config.json` on a line running inside a team's
folder or the `teams` folder), its reads too, since a shell line's writes cannot be told from its reads. Elsewhere in
the kit home a `config.json` is refused only where it may land on a team config: a line the guard cannot read word by
word (a folder move, a program run in another folder, a word only known when it runs, a script file or a shell fed by
a pipe), one naming a `teams` folder, a name or pattern a folder walker matches at any depth (`find -name
config.json`, a glob), a spelling whose folder the line does not fix (`~/`, `D:config.json`, a device or share path),
or a path that resolves, written or through a link, to a team config; so `cat other-repo/config.json` run from the
kit home passes. Like the install guard, it reads a line of only teamrig record commands without its prose, so a team
config path in a `--note` or `--ref` passes. On Windows a file tool's device path (`\\?\`, `\\.\`),
share path or data stream naming a `config.json` is refused too, as no spelling check holds it to one file. An edit
of the config's other keys stays open, and so
do a line that only runs `teamrig view <path>` and the host's own read tool, which the reason names. The reason names the keys the call changes: "teamrig config guard: this Edit changes roles, exec in the team config (...). Its owner-gated keys (...) are permissions or owner gates, the owner's to change: a service role's holders with `teamrig roles grant` or `revoke`, which ask the owner, the rest in the owner's own editor, then `teamrig config validate`, or, for a key of one value once an owner key is enrolled, with `teamrig config set <key> <value> --yes` in the owner's own terminal. ..."

It holds each team's exec audit log (`teams/<team>/exec/audit.jsonl`) the same way: the log carries every privileged
command's approval and the runtime pin's ([exec node-pin](commands.md#teamrig-exec-node-pin)), so a session's Write,
Edit or MultiEdit of it, by any spelling of its path (a link and the 8.3 short name `AUDIT~1.JSO` included), and a
shell line naming it (`exec/audit.jsonl`, or `audit.jsonl` run from a team's exec folder or on a line that names
one, as `cd` into it first) are refused: "teamrig exec log guard: ... only teamrig exec appends to it". `teamrig exec status`, `teamrig view <path>` and the host's own read tool read it.

It holds each team's folder of terminal host copies (`teams/<team>/terminal-hosts`) too: teamrig runs the copies there
of the hosts the owner pinned ([owner pin](commands.md#teamrig-owner-pin)), and a host may open a file of its copy
after teamrig checked it. A session's Write, Edit, MultiEdit or NotebookEdit of a path in it, through a link or by its
short name `TERMIN~1` too, and a shell line that names it with a team's folder in reach (a `teams/` path, `.teamrig` or
`TEAMRIG_HOME` on the line, or run from the kit home or a folder in `teams`) or that runs in it, a read included, are
refused: "teamrig host copies guard: ... only teamrig itself writes there". `teamrig view <path>` and the host's own read tool read it.

It holds each team's chat folder (`teams/<team>/state/chat`) against a shell line as well; a file tool's write there is
[the delivery guard's](#before-a-file-write-the-delivery-guard) to refuse. It refuses a line that names `state/chat`
with a team's folder in reach (as above), one that names `chat` while it runs in a team's `state` folder or names that
folder itself, as `cd` into it first, and one that runs inside the chat folder, a read included: "teamrig chat guard:
this Bash line names a team's chat folder or runs in it, ...". A project's own `chat` folder passes, and the Read tool
reads the team's. A state folder the config moves out of `teams` is held against the file tools only.

It has no setting, and a broken config keeps it on: the file is found and read again at each call. Like the
pass-record guard it reads only the call, so it cannot see a script the line starts that writes the file: while
sessions and the owner share one account, it stops a slip, not a determined session.

## Before a shell command: the service-role allow

A service role is the owner's standing yes to one session running a few teamrig commands for an outside service, so
its holder does not stall on a prompt for a job the owner gave it, such as closing the GitHub issue a fix landed for.
With `prompts.routeAllow` on (its default), whatever `prompts.hookAsks` says, `hook route-allow` lets a Bash line run
with no permission check when all of these hold:

- **it is one role call, as written**: `teamrig issue close <owner/name#n> [--reason completed|not-planned|duplicate]
  [--duplicate-of <owner/name#n>] [--comment "<text>"]` or `teamrig issue migrate <rows file> --yes`, through this
  install's own launcher, with `--session <you>`, required, and no flag but these, as one plain command (an output redirect such as `2>&1` aside). The issue's repository is on
  `github.repos`. A text is double-quoted with no `"`, `\`, `$`, backtick or line break inside, and the line has no
  single quote or backslash outside one, so bash runs the text as written. Every text the Bash tool's shell may run
  reads as the same call. A ship is `teamrig queue --kind test --session <you> --what "<text>" [--task
  T<id>] [--detach] [--max-minutes <n>] -- node <shipTool> <worktree> <plan.json>`, and a merge the same under
  `--kind ship|merge` with `--merge [--approved <sha>] [--note-file <file>]` after it, or `... -- node <shipTool>
  merge <worktree> [--approved <sha>] [--note-file <file>]`, or the release merge `... -- node <shipTool> merge
  <main checkout> --release T<id> --approved <sha>`, every path absolute, `--session` required here too; the
  `merge` form alone may add `--light`, as it takes the host back with step-back before its local work;
- **a migrate reads the team's task files**: its rows file is named by an absolute path inside one task folder of
  the team (`<team>/tasks/T<id>/...`, what `teamrig files T<id>` gives), never `--out`, so every row it opens an
  issue for was written where the team keeps its task files; the register lets the holder of `issue migrate` point
  any session's task of the team holding no issue at its new issue, the ref alone, never one kept local (`local:
  <why>`);
- **the text posts as it reads**: no format or bidi character (a right-to-left override, a zero-width space), no line
  or paragraph separator, and no @-mention (`@bob`, `@acme/team`; an @ inside a word, as in an e-mail address, is fine),
  so a role never pings someone or posts text that reads other than it is without the owner seeing it;
- **a ship runs only the holder's own work**: `<shipTool>` is the `shipTool` [delivery.repos.shipTool] of a delivery
  repository, a tracked file of a checkout of that repository with no change at all whose HEAD makes the default
  branch's tree as of the last fetch, so what runs is main's current code, never a past main's (`teamrig queue`
  checks it again as the step is queued and at its start, when a later main with the same tool code runs too); the
  worktree is a linked worktree of
  the same repository inside its worktree folder, on a task branch (`t<id>-...`, never a protected branch) whose task
  the session owns, `--task` names that task when given, and the plan and note sit in that task's files folder; a
  release merge names instead the repository's main checkout and a release task the session owns (`--task` the same
  one when given), and the ship tool's own gate checks the lead's approval of that task at the head it reads from
  origin and that the head holds only the release;
- **the tab is the holder's**: every inbox mark this Claude Code session ever wrote names one session, it is on the
  roster, and it is the session the call's `--session` names (the hook never falls back on `$TEAMRIG_SESSION`, which
  the shell may set otherwise). A tab that ever read or bound as two sessions holds no role, so `inbox read --session
  bravo` from alpha's tab never lends it bravo's role;
- **a role gives it**: one of `serviceRoles` names the session among its holders and the command among its commands;
- **every guard passed it**: the same push, package, secret, db-write, exec, pass-record and service-role guards as
  the route allow; a guard that refuses answers instead;
- **the role is under its cap**, for a close or migrate: fewer than `prompts.serviceRoleDailyCap` (10 by
  default, 0 to 200) closes and migrated issues the role allowed in the last 24 hours; a migrate counts each
  issue row of its rows file and is refused when they do not fit the room left, and a rows file it cannot read or
  parse gets no role. Past it the call is refused, with the reason
  "teamrig: the service role github ran its 10 calls of the last 24 hours (prompts.serviceRoleDailyCap), so this
  one is refused. ...". A ship or merge counts toward no cap: it acts only
  on the session's own task branch, through the ship tool's own checks.

Each allow writes a line to `state/prompt-answers.jsonl` naming the session, the role, the command and the issue,
the migrate's rows file and its issue rows' `count` or the ship's branch (`"answer": "role"`), never the text; the cap counts those lines, so a log it cannot write lets
nothing past. It counts only the calls this allow answers: a close or migrate the AI CLI's own permission rules or
mode already let run, such as a session's own `issue migrate --yes` for its tasks, never reaches the allow, writes no
line and is not counted. A config with any issue, or one a newer teamrig wrote, gives no role, and `prompts.routeAllow: off`
takes the allow away without a release. A permission rule or another hook that denies the call still wins: Claude
Code applies a deny over any hook's allow. Anything else, a role call it does not allow included, goes on to the
permission check.

A near miss gets a hint: when some role gives `queue ship` or `queue merge` and a `teamrig queue` line runs the
team's ship tool (a relative path read from the call's folder) but is off the form above, the hook hands the model
context naming each condition it failed (no `--session`, a relative tool path, a queue flag or word the form does not
take, a `--kind` that does not fit the run, an extra word in the tool's part), such as "teamrig: this queued ship or
merge runs the team's ship tool but is not the form a service role allows, so no role allow: no --session: a role
call names the session it runs as. ...". The hint decides nothing and logs nothing: the permission check answers the
line as it would have.

## Before a shell command: the read-only allow

Claude Code asks before a shell line its settings do not allow, reads included, and a settings rule matches only a
command's start: `Bash(grep:*)` cannot tell `grep x f` from `grep x f > out.txt`. With `readonlyShell.enabled: true`
in the team config, `hook readonly-allow` reads the whole line, as Bash or as PowerShell by the tool that runs it,
and lets it run without a prompt when every command in it, substitutions and loops included, provably only reads:

- **Bash**: `cat`, `head`, `tail`, `grep`, `wc`, `cut`, `tr`, `nl`, `ls`, `echo`, `cd`, `pwd` and `sleep` with any
  arguments; `sed` printing lines (`sed -n 5,20p`), `awk` printing fields (`{print $1}`), `sort` with no output
  file, `test` and `[`; `git` with a reading subcommand (`status`, `log`, `diff`, `show`, `blame`, `grep`,
  `ls-files`, `rev-parse`...) and no `-c`, `--output` or `--ext-diff`; `kubectl get`, `describe`, `logs`, `top` and
  the like, with no `--raw`, `--kubeconfig` or `--server` and no secret named; an unquoted index such as
  `custom-columns=IMG:.spec.containers[0].image` or `{.items[*].name}` reads, since such a glob can only match the
  one file named by its text with the brackets dropped, and kubectl gets one of those two. Pipes, `&&`, `||`, `;`, `for` loops
  and `$(...)` join them. A redirection may only read a file, copy or close a descriptor (`2>&1`) or throw output
  away to `/dev/null`. A line may set its own variables, but no name Claude Code's environment or its newest shell
  snapshot exports (a program reads an exported one: `npm_config_prefix`), none bash or a listed program reads
  (`PATH`, `IFS`, `TMPDIR`, `GIT_*`, `KUBE*`, `LESS*`, `NODE_*`, `PAGER`, `EDITOR`...), and none at all under the
  snapshot's `set -a`; a line that exports (`export`, `declare -x`, `set -a`) is refused. A variable the line sets
  once to plain text, unconditionally and outside any block or pipeline, reads as that text in the commands after
  it, so `pod=x; kubectl logs -n app $pod` is checked as `kubectl logs -n app x`.
- **PowerShell**: reading cmdlets by their full names (`Get-Content`, `Get-ChildItem`, `Select-String`,
  `Select-Object`, `Where-Object`, `ForEach-Object`, `ConvertFrom-Json`, `Format-Table`...), `Set-Location`, `git`
  and `kubectl` as in Bash, script blocks written in the line (each checked like it), the line's own variables (not
  `$PSDefaultParameterValues` or a preference), and string, date and list methods that return a new value. No
  alias (a profile can redefine one), cast, `-as`, call operator, static member but the clock (`[DateTime]::Now`),
  `-OutVariable`, splat, or redirection but to `$null`.
- **Trusted prefixes**: `readonlyShell.allowPrefixes` lists commands the team trusts with any arguments, each by
  its leading words (`npx tsc --noEmit`; at most 16). A prefix vouches for every argument after it, so leave out a
  tool one of whose flags writes: `eslint --fix`, `jest -u` (rewrites snapshots), `jest --outputFile`.

It only ever allows: a line it cannot prove reads prints nothing, and Claude Code's own permission check decides,
as without the hook; so it does outside a team, with a missing or broken config, or on any error. Claude Code ranks
one hook's `deny` over another's `ask` over an `allow`, and its settings' deny and ask rules still apply under an
allow, so the push, db-write and service-role guards' questions and the package, secret, pass-record and service-role
guards' refusals always win. It never allows a line
that prints or holds a secret ([the secret guard](#before-a-shell-command-or-a-read-the-secret-guard)), even when
`secretGuard.secretReads` or `secretGuard.writes` is `allow`. The hook reads the session's team
(`$TEAMRIG_TEAM`, else the project's), never the team of a folder the line moves into. On Windows, Claude Code's
Bash tool halves each run of backslashes not followed by a double quote, rounded up, before bash reads the line, so
a Bash line must only read both as written and halved: `ls a\\\; rm -f x` reads as one `ls`, but bash gets
`ls a\\; rm -f x` and runs the `rm`, so that line gets the prompt. The push, package, secret, exec and db-write
guards weigh both readings the same way and answer for the stricter one, so `echo a\\\; git push origin HEAD:main`
is asked about like the push bash runs. Like the guards, it reads only the line, so it cannot see:

- git obeying the repository's own config, which can name a program to run (`core.fsmonitor`, `diff.external`): it
  trusts the repository as git does;
- a variable only the shell's profile exports (or `set -a` does), or a profile function or alias that shadows a
  program's name;
- what a trusted prefix's arguments make its tool do.

## Before a question: the picker guard

Claude Code's question picker (`AskUserQuestion`) stops the session until the person answers, and the owner may be
away for hours, so a session that asks the owner one task's decision moves none of its other tasks meanwhile. With
`pickerGuard.enabled` in the team config, on unless a team sets it false, `hook picker-guard` refuses the picker in
every session and helper of the team, and its reason says what to do instead:

1. decide it when it is the session's own to decide, and note it on its task;
2. else record it on its task: `teamrig set <id> --status waiting --waits decision:owner` with a note and its
   decision card (`--question`, `--options`, `--recommend`, `--default`); the lead brings it to the owner;
3. go straight on with the next task that does not need the answer;
4. only when no task is left, end the turn with the question in plain text and a `Decision needed:` line (the
   decision circle with tab status on).

The lead's own thread is refused too, in the owner's daily meeting as well (from `teamrig meeting start` to its end or
lapse): the meeting asks in plain text, so the lead's reason there says to read the card, its options numbered and its
recommendation first, let the owner answer in their own words and record the answer. Outside the meeting the lead's
card goes on the next meeting's agenda. In a tree of teams (`team.parent`), a sub-team's lead in its own open meeting
with the owner gets the lead's plain-text reason (T2985); outside one its reason says to record the card, then tell
its parent lead in one `teamrig inbox add --to <parent team>/<lead>` line, who carries the decision up, or ask it at
the owner's meeting in its tab (`teamrig meeting start`); with no task left it ends its turn. Any session the owner
meets in its own tab, booked or on the spot (`meeting start --about`), a worker too, gets the same plain-text reason
naming its meeting until it ends (T2985); its helpers keep theirs. A team whose `team.parent` has
no config counts as a root. A helper is refused always, the lead's too, since its picker stops the
session that started it: its reason says to decide it within its brief, else to end its report with the decision,
for that session to record. `ExitPlanMode` stays allowed: plan mode starts only when the person chose it in that tab,
and the tool is its only way out. A tab that is no session of the team (no `$TEAMRIG_SESSION` and no inbox read)
keeps the picker. With tab status on, a
refused picker leaves the tab's circle as it was, since no question waits. The refusal is the hook's PreToolUse
`deny`, not a permission rule; outside a team, with the guard off or on any error the hook prints nothing, so the
picker opens.

The same switch covers a Bash line that leads with `cd D &&` (since 0.375.0). Claude Code asks a person before such a
line when git runs after the move or `D` lies outside the session's folder, in auto mode too, and that prompt holds the
session until someone answers. In a team session the hook refuses the line before the prompt opens, and its reason
quotes the line's rerun form, which runs the same commands in the same folder with no `cd` (`git -C D ...`,
`env -C D ...`). A line with no rerun form (a `cd` mid-line or after a `;`, a folder only known when it runs, such as
`cd "$S"`) is refused too when git runs after its `cd` or the `cd` may leave the folder, and its reason names that
`cd` near its start, where a cut preview still shows it, and says to drop the `cd`: `git -C <dir>`, `env -C <dir>` or
absolute paths. A folder only known when it
runs, `cd` alone (home), `cd -` and a `cd` with options count as leaving. A line that stays in the folder and runs no
git, a `cd` with nothing else on the line, and a PowerShell line are left to Claude Code.

## After a tool call: the loop nudge

Every call re-reads the session's whole context, so six reads in six calls cost about five context re-reads more
than six reads in one message. After each `Read`, `Grep`, `Glob`, `Bash`, `PowerShell`, `Edit`, `Write`,
`MultiEdit` or `NotebookEdit` call, the hook counts the calls in a row since your last prompt that each ran one read,
lookup, edit, test, build, git or teamrig step. A call with several tools, or one tool of another kind (a helper, a
message, a script), ends the run. When the run reaches `loops.chainNudgeAt` (6 by default; 0 turns it off), the
model gets one line after the tool's result:

```text
teamrig: 6 single-step calls in a row this turn (about 65k W of re-reads at this context); put independent reads in one message, and an edit with its re-test.
```

When an edit and then its test ran in separate calls, the line says so. It comes once per run: the next call
counts 7 and stays quiet. Calls inside a helper are not counted; only the main thread's are. `teamrig budget
--loops` counts the same patterns over the day.

With `budget.enabled` on, the same hook also counts the tab's use for the [budget](#the-daily-budget-warnings-and-the-helper-gate) once its
transcript has grown a megabyte past what was last counted, as the Stop hook does at a turn's end. A turn that runs
for hours, with many calls and compactions, reaches the budget as it goes rather than only when it ends.

## After a failed send: the inbox line

A send to a name no live session answers to (a remembered pipe, an old name, a session that has exited) does not
fail the tool: it returns `success: false`, and the message is lost unless the sender writes it down. After such a
`SendMessage` result, the model gets one line:

```text
teamrig: the message to shop-lead was not sent (No agent named 'shop-lead' is reachable.); leave it as an inbox line, shown at lead's next prompt: `teamrig inbox add --to lead --text "..."`, or with `--wake now` if lead must act on it now.
```

With `wake.enabled: false` the line stops after the command, since a line then wakes no one. For a name that is no
team session, the line points to `teamrig who`, which prints the names to message by. For a
name Claude Code keeps for itself (`main`, `team-lead`, `user`, `system`), where every send fails, it adds why:
``team-lead is a name Claude Code keeps for itself, so a message sent to it never reaches a session.``
Outside a team with a config it says nothing.

## After a shell call: the CLI by its path

Claude Code puts the plugin's `bin/` folder on the Bash tool's PATH through its shell snapshot, which it rebuilds at
the first Bash call after a plugin reload, within 10 seconds. On a busy machine the rebuild can fail; the Bash tool
then runs without the folder until the next reload, so the bare `teamrig` is not found. A session left there tends to
run whatever copy it finds in the plugin cache, often an older version. After a `Bash` or `PowerShell` call whose
output holds the shell's own line for a bare command it did not find (bash, sh, zsh, fish, PowerShell or cmd), as a
line of its own, the model gets one line naming
the copy its own hooks run:

```text
teamrig: the shell did not find the bare `teamrig` command (Claude Code's shell snapshot failed to rebuild after a plugin reload). For the rest of this session run the installed copy by its path: `node "/home/you/.claude/plugins/cache/teamrig/teamrig/1.2.0/dist/cli/main.js" <command> ...`, never another copy from the plugin cache (another version). The user's /reload-plugins brings the bare name back.
```

It answers in a team or not, and says nothing after any other call.

## After a send past a sub-lead: the route reminder

A leader may still message a session under one of its sub-leads (`leads` in the config) directly, and the message
goes, but such work should go through the sub-lead. After a delivered `SendMessage` to a session under a sub-lead
below the sender, the model gets one line naming the sub-lead it skipped, the one right below the sender on the
receiver's chain:

```text
teamrig: app-bravo works under app-alpha: route such work via app-alpha next time; an urgent incident (a message starting CRITICAL) stays direct.
```

A message that starts with CRITICAL, an urgent incident, gets no line, nor does one from the receiver's direct leader,
or one up or across the tree. `teamrig inbox add` prints the same line, by ids, for each session it names past a
sub-lead, never for a group (`all`, `leads`, `group:<leader>`, `team:<team>`, `tree:leads`). Outside a team with a config it says nothing.

## End of a turn or a helper: a dropped skill edit

Skills are plain files every session edits (a trap it hit, a date it verified), outside any branch or review. When
two edit one skill at once, Claude Code refuses the later edit: the file changed since it was read, or the text the
edit anchors on is gone. The refusal is right; the change is lost only when the agent then ends as if it landed. So
at the end of a turn (`hook stop`) and when a helper is about to hand back (`hook subagent-stop`), teamrig reads the
turn, or the helper's whole run, and when an edit of a file in a skill folder was refused and not redone later, it sends
the agent back once. The host's adapter says which files a call edits (a patch of several files names each) and
which folder is a skill's, a moved config folder's too; a host that tells no skill folder gets no such check:

```text
teamrig: a skill edit was refused and never redone, so the file lacks it: web-deploy (/home/you/.claude/skills/web-deploy/SKILL.md: String to replace not found in file.). Another session may have changed the file since you read it: read it again and redo the change on its current text, or say why you dropped it.
```

It asks once per stop (never on a stop it already sent back), and the rest of that turn's end waits for the next
stop. A shell edit (`sed`) is not read. Outside a team it says nothing. `check` flags the line that made such
collisions common: a `Last verified:` line with a note after its date (`VERIFIED-NOTE`), which every run rewrote at
its end; with the date alone, two runs agree, and a lesson goes on its own line.

## End of a turn: a hand step typed into the reply

Core rule 11 hands the human a step to run by hand only as a file the security reviewer audited, run by one line
with its sha256 ([the hand-step skill](../hand-step/SKILL.md)). A decision card is refused at `set` when it types the
step; a reply is read here. At the end of a turn of a team session, when the turn's reply holds a fenced shell block
(`bash`, `sh`, `powershell`, `cmd` and the like), a fenced JSON block, or a PowerShell call line (`& '<path>'`, in a
fence with no language or in the text), and nowhere a sha256 (a whole one, or `sha256` and 8 or more hex just after,
as the card's run line `(sha256 7a0d9294, audited by security)` shows it), `hook stop` sends the session back once:

```text
teamrig: your reply handed the human a shell block with no pinned sha256. Core rule 11: a step the human runs by hand that changes anything or touches a secret reaches them only as a file the security reviewer audited, run by one line with its sha256 (skill hand-step). If it is such a step, tell the human now not to run it from chat, and hand it as an audited file. If it only reads (changes nothing, touches no secret), say so in one line; write read-only, or what a quoted block is the result of ("call 2 returned:"), on the line before such a block next time.
```

A block or call line whose line before, or own line, says `read-only` is let by, and so is one whose line before ends
on a colon with a past-tense verb for what a call gave back (`returned`, `printed`, `came back`, `answered`,
`replied`, `responded`), says no `will`, `once`, `after` or `you`, and hands nothing over on either line (no `run`,
`paste`, `add`, `set`, `write`, `copy`, `apply`, `use`, `try`, `change` and the like). That is a quote of a tool's
result, which a reply on a host whose transcript teamrig does not read shows the human when asked what a
call returned; a noun such as `output` or `results` marks nothing. A backticked short hex alone pins nothing: a commit id would match it. It asks once per stop (never on a stop a hook already sent back), after a
dropped skill edit and before the rest of the turn's end. Outside a team, and in a tab that is no session of it, it
says nothing.

## End of a turn: keep working while a task waits

A task that waits on a decision, an approval, a peer's task or a time should not idle its session while other work
is there. So `teamrig set` to `waiting` (with `--ask` too) records a one-time ask for the task's owner, and at that
session's next turn end `hook stop` takes it: while the task still waits and the session owns a task it can start,
it sends the session back once, and no session twice within an hour of its last push, whose time
`state/keep-working-pushes/<id>.json` keeps:

```text
T1 waits (decision owner), and you own work that does not come after it: T2 "Fix the login" (p1). Work it now in plan order (`teamrig list --session web`); leave a task that is the same change as T1, and say so in one line. If you already work one and wait on a background step, end the turn again.
```

A task it can start is its own task it can go on with, other than the waiting one, most urgent first: open or
in-progress, or waiting or verifying with every wait cleared, and, when never started, past every `after` task. A
task not started that comes after the waiting one, directly or through another unfinished task, stays untouched,
and so do its closed tasks, those still waiting or verifying on a reason not cleared, and an unstarted one the
[WIP rule](commands.md#teamrig-set) would hold at its start (Improvements behind Roadmap work that can move, or a class past its
share of the week [priorities.allocation] while it has work under its class's share that can move, or all week under
`priorities.allocationPolicy` `fixed`), so the push never sends a session past the team's ranking, and a session with
nothing else to do is sent to work of a class past its share. The lead, while
`leadBoundary` is on, is asked to hand code work to the session owning its area (`teamrig update <id> --owner
<session>`) and work the rest. It asks at one stop only, never on a stop already sent back or while a context
refresh is under way (the ask then waits for a later stop), and never in the budget's quiet hours or while its
budget holds it (never under `budget.overAction` `warn`) or a short day pauses it (the day-start wake brings it back to its work). With nothing it can start, the turn ends as
it would, and a turn that asks the user to decide shows [the decision circle](#every-event-tab-status). A hired
session asked to write its handover is asked that first.

## After a tool call: the lead boundary

The lead decides, briefs and reads results; the owning session, a helper or a hired worker does the work. On
the lead's tab (`roles.lead`), the same hook counts the turn's calls that are work to hand off:

- an edit outside its own files, or a git step that changes a repository (`commit`, `push`, `merge`, `rebase` and
  the like);
- a test run or a build;
- research: a web page read or a web search, or a search (a search tool, a shell `grep`, `rg` or `find`) of another
  session's place in the team's teamrig folder (`notes/<session>`, `handover/<session>/`, the folder `tasks/T<id>`
  of a task the register gives another owner) or of a shared folder there, such as all the notes, or of a sub-team's
  folder, whose questions go to the lead of the child team it hangs under (`web/lead`, for a grandchild team `ui`
  under `web` too);
- a code search: a read of a source file, a search tool, a shell `grep`, `rg` or `find`.

Each call counts by what the tool does, whatever your AI CLI names it.

Its own files are the team's teamrig folder, Claude Code's memory folders and session scratchpads, its sub-teams'
configs, rules and states, and `leadBoundary.ownPaths` (`~` is your home, `*` one folder name), so its board, notes, agenda and scratch files never
count, nor does reading results, boards and docs. In the teamrig folder only a search of the config, the rules, the
register's state, a place named for the lead or the folder of a task the lead owns is the lead's own; another search
there looks for an answer another session owns. A task folder the register cannot tell the owner of (it cannot be
read, or holds no such task) counts as research too.
At the turn's first edit, its first test or build, its first research and its `leadBoundary.searchNudgeAt`-th code
search (3 by default; 0 never), the lead's model gets one line:

```text
teamrig: the lead edited hook.ts itself. The lead hands such work to the owning session (a register task), a helper or a hired worker, and keeps to deciding and briefing [leadBoundary].
```

The research line names whom to ask: the session whose place the search looked through (for a task folder, the
task's owner), else the owners of the
tasks the turn's prompt names (`T123`, read from the register), else the session that owns the question:

```text
teamrig: the lead did research itself (vendor.example). Send the question to symbols as a register task with a deadline and relay its answer [leadBoundary].
```

At the turn's end you see what the lead did itself:

```text
Lead boundary: this turn the lead did 2 edits (CLAUDE.md, hook.ts), 1 test or build, 3 research lookups (vendor.example, a web search, notes) itself; it delegates such work [leadBoundary].
```

It never blocks. `leadBoundary.enabled: false` turns both off. A helper's calls are not counted: handing work to one
is the point.

## End of a turn: context refresh

At the end of every turn, the Stop hook measures your context from the transcript. At or over
`refresh.contextTokens` (120,000 by default) or the session's own size in `refresh.sessionContextTokens`, at a task end
after every `refresh.everyTasks` finished tasks (3) with the context at
`refresh.everyTasksMinTokens` (80,000) or more, or when the lead asked with `teamrig refresh <id>`, it keeps you going with one instruction: write your handover to
`<home>/teams/<team>/handover/<id>/<id>.md`, replacing the whole file, with only the state the register lacks (a how-to goes
in a skill, a code map in a reference file it names), not task statuses (the fresh start
[lists them live](#session-start)), in a `## State` and a `## Next steps` section, then end your turn and start
nothing new (mid-task it says `refresh now rather than at a task end`). The turn's end takes a handover written since
the ask with both sections as ready, with no call. One that falls short is asked to be fixed once per version:
`teamrig: your handover is not ready yet: <gap>. It needs a ## State and ## Next steps section. Fix it and end your
turn`, and where only a section is missing, `or, if it is complete as it is, run teamrig refresh --ready --session
<id>`, the call that still answers the ask. A handover over `refresh.handoverMaxBytes` (20,000 bytes) falls short:
rewrite it whole and short, since your fresh start reads all of it. A task you mark done between the ask and the
turn's end keeps the refresh pending: the turn's end still takes the handover, after or before that `set`.
Once it is taken, the turn's end tells the user `teamrig: shop-web finished T2 and wrote its handover; type
/clear for a fresh start` and sets the tab title to `[shop] web: type /clear`: the user clears once done with the
screen, which a `/clear` wipes. With `refresh.autoRestart` on for the session (`true`, or `"lead"`, the default, for the lead) it says `teamrig starts it fresh once it has been
idle 15 s (type anything to keep this context)` instead, the title reads `[shop] web: restarting`, and a hidden
`teamrig restart` then waits until the tab has been idle
`refresh.restartDelaySeconds` (15) with nothing running and its last turn ended, and the plugin's mod runs `/clear` in
this tab. Where no mod claims it within 10 s, the restart ends this Claude Code and starts it again: in the same tab
when `teamrig open` started it, else in a new tab. It never does that while this Claude Code runs a background shell
(a background command or a monitor), which the end would take too: your inbox then says to type `/clear`, which
keeps it. When the turn ended in a forked worker the host runs outside the tab (a fork of this conversation), the
worker arms no restart and gives no notice: the tab's own Stop hook does, for the tab. teamrig's own wake for work
handed meanwhile waits for it, and wakes the fresh session. When you have no work you can start then (no task you may
start now, at any priority), the restart waits for work instead: the message ends `it has no work it can start now, so
teamrig starts it fresh once a wake brings it some (type anything to keep this context)`, the title reads `[shop] web:
waits for work`, and the wake check that finds work for you (a task handed, an urgent line, the day start) starts the
restart rather than waking this context, so the work wakes the fresh session. When the budget, the week's stop or quiet
hours hold all the work you could start, the restart waits as well: the message says `the budget or quiet hours hold its
work now`, the title reads `[shop] web: work on hold`, and the wake check looks every 10 minutes whether the hold is
over, then starts the restart; a wake that brings work that goes on past the hold (a blocker, a p0 task under a daily
hold) starts it at once. Where no wake check looks at the idle session (`wake.enabled` false, an AI CLI
whose idle sessions teamrig cannot wake, or one it wakes only through the idle pass with `open.idle.mode` off) a hold does
not make the restart wait. The lead, and a session with a live
recurring scheduled job (`CronCreate`), never waits for work: its next turn comes anyway. A prompt the user sends first
cancels the restart, a scheduled job's prompt does not, and you keep this
context until your next task end asks again, or your context grew a fifth of `refresh.contextTokens` more; text typed but not sent holds the mod's `/clear` ([below](#the-mod-the-refreshs-clear)), and is lost only where the restart ends this Claude Code. When the restart cannot start, the message
and the title are the `/clear` ones above. On Windows an ended Claude Code runs no SessionEnd hooks: `refresh.endCommand` names a
program run in their place, given their input. While background work you started (subagents, background
commands, monitors, workflows) has not reported back, the ask still comes, saying how many still run and asking the
handover to say what their results still need; the notice, the mod's `/clear` and the restart wait for a later turn
end, so a fresh start never cuts that work off. Work you stopped with TaskStop counts as ended, though Claude Code
sends no report for it. The hooks read that from the transcript (work started within the last 6 hours); the mod below
also asks Claude Code before its `/clear`, and holds while a helper of this session still runs. While the owner's
daily meeting is open (`teamrig meeting start` to `meeting end`, or its lapse 4 hours on), the lead is neither asked
nor told its handover is written, so no restart cuts the meeting off; a booked meeting holds the session met and
those joining the same way, from its `meeting start M<n>` to its `meeting end M<n>`, its drop or its lapse 4 hours
after the start. The end of the turn that ends the meeting asks at once. Past `refresh.compactCeilingTokens` the
refresh goes on even then, so no session runs out of room in a meeting. A `/clear`, a new process or a compaction starts the task count over. Each finished task is judged once, so
it never loops. Steps: [workflows.md](workflows.md#handover-at-high-context). `refresh.enabled: false` turns it
off. A turn that runs past `refresh.contextTokens` is asked within the turn by the plugin's mod
([below](#the-mod-the-refresh-within-a-turn)), since Claude Code would compact it before this hook ever asks.

## The mod: the refresh within a turn

The Stop hook asks only at a turn's end, so a session busy in one long turn would reach Claude Code's own
compaction first. In each interactive tab the mod reads, after each tool result of the main conversation, the
context the last reply read. Once it reached the size the CLI named, it runs `teamrig hook refresh-mid`, which asks
as the Stop hook does, but within the turn: `teamrig: your context is 132k (refresh at 120k), so refresh within this
turn: finish the step you are on and start no other. Write your handover to ... and end your turn: the fresh start
follows it.` The mod adds the ask to the tool result's context, which you read and the user does not see. Only the
size asks within a turn: the lead's request and the task count wait for a turn's end. Background work still running
does not hold the ask, which names it, as at a turn's end; an open owner meeting holds it, for each session in it (the lead in its daily meeting, the session met and those joining in a booked one). A turn that ends with no handover marked ready after a mid-turn ask is asked once
more by the Stop hook. A handover marked ready is never asked over before the turn's end announces it, even when the
result of the `refresh --ready` call itself is past the size, so the restart still follows the turn.

The mod sends the context window reported with the context, and the CLI keeps it in the session's refresh
state, since the Stop hook is never told it. A session's own size in `refresh.sessionContextTokens` is capped at 80%
of that window, within a turn and at its end, so it asks before the window compacts: 160k on a 200k window, 800k on
a 1M one. A window not reported yet counts as 200k, and one tab's window says nothing of another tab of the session:
there it counts as 200k until that tab's own mod reports. The first turn end that caps it on a window tells the user, once
for that window: `teamrig: refresh.sessionContextTokens.lead (900k) is past 80% of its 1000k context window, so lead
refreshes at 800k`. The team's `refresh.contextTokens` holds as set, on every window.

Before Claude Code compacts the main conversation on its own (its automatic compaction, or the summary it computes
ahead), the mod runs `teamrig hook compact-check` with Claude Code's estimate of the context. While your handover
is asked for or written and the estimate is under `refresh.compactCeilingTokens` (185,000 by default: past the
167k where Claude Code compacts a 200k window, 15k under the window; 0 turns it off), or under 80% of a larger
window reported (800k on a 1M one), the mod skips the compaction, since the fresh start replaces it. Once per tab it also holds back the first automatic compaction with no refresh
pending, or one that comes after a handover announced whose restart never came, at any size: it records an ask for
the handover, so the turn's end asks for it and the fresh start follows in place of the compaction. A fresh
session's own start, before its context grew past the size it started at, is not taken for one. A tab is never held
back twice, so if the fresh start still does not come, the next compaction goes. Past that, at or past the ceiling,
or when the CLI cannot answer, the compaction goes, so a session never runs out of room. The user's `/compact`, a
plugin's and a helper's compaction are left alone.

On a machine with managed settings, Claude Code can seat a managed mod before the plugin's that sends the
compaction on past the user's mods, so the mod's check never runs. Claude Code's `PreCompact` hook runs either way:
`teamrig hook pre-compact` makes the same decision there, for an automatic compaction only, and holds it by answering
`{"decision":"block"}`. That hook is told no estimate and no window, so it estimates the context from the transcript
(the last main reply's context plus the bytes written since, at 3 bytes a token) and takes a 200,000-token window.
Where both run, a hold by either one holds the compaction; the hook's estimate reads high (Claude Code's counts about
4 bytes a token), so it lets go no later than the mod would.

## The mod: the refresh's /clear

A hook cannot run `/clear`; a plugin mod (`hooks/register.ts`, named under `modules` in `hooks.json`) can, through
Claude Code's own command API. In each interactive tab it asks `teamrig hook clear-dir` once for the ask folder,
then looks each second for an ask for its tab's Claude Code session. It tracks turns, and leaves an ask that comes
while one runs: the restart takes that one back and asks again once the session is quiet. Otherwise it asks Claude Code
for the session's agents (`$.agent.list()`). While one is live (not completed, failed or killed; an idle teammate
counts), or Claude Code will not list them, it runs `teamrig hook clear-claim --hold --why <reason>` and no
`/clear`: the restart ends nothing, waits for quiet and asks again, and gives up after an hour of it, naming
the last hold's reason in its log row and your inbox line (`it stayed busy for 60 minutes (its tab last held the
/clear: 1 agent of this session still live: code-reader idle "Map the market-data pages")`: each live agent's type,
status and task, so one Claude Code still lists after it handed its report back shows which it is). Else it runs
`teamrig hook clear-claim` and, on `taken`, runs `/clear` the way you would. The `/clear` then runs the
`SessionStart` hooks above, so `hook refresh-wake` starts your first turn at your handover. A Claude Code that does
not load mods leaves the ask unclaimed, and the restart ends and restarts the session instead.

The time live helpers hold the refresh has a cap of its own, `refresh.helperHoldMaxMinutes` (120), and does not count
towards the restart's hour: the restart goes on past it, asking once a minute then, or every
`refresh.restartDelaySeconds` when that is longer. The mod says since when they hold it (`--helpers-since`), and the
cap counts from there. Past the cap `refresh.helperHoldAction` decides:

- `ask` (the default) writes one line to the inbox of the session's leader (the sub-lead that lists it, else the
  lead; the lead's own session gets it itself): `web's refresh is held since 14:05 EST, past
  refresh.helperHoldMaxMinutes (120 min): 1 agent of this session still live: code-reader idle "Map the market-data
  pages"`, then that its restart still waits for them, and what the leader can do in its tab. The restart
  ends no helper and asks on, every 5 minutes, so the refresh comes once they end. It stops 24 hours after it started
  (an hour past the cap when that is later), as it does after its hour, and the band says so.
- `clear` runs the refresh through them, which ends them and loses the work they had not handed back. The band says
  when from their first hold on: `(since 14:05); it refreshes at 16:05 even so`. Your draft, your recent keys, your
  Hold and the band's count still hold it. It never ends the session itself, even where that runs at another effort
  level, which then stays.

With `refresh.helperHoldMaxMinutes: 0` nothing happens past any time, and the restart gives up an hour after it started,
as for a busy session. A list of agents that the AI CLI would not give never counts towards the cap: it holds the
refresh, and the hour counts. Helpers the transcript shows as running put off the ask for the handover itself, so no
restart waits for them yet; the cap is for those that only the AI CLI's own list shows, such as an idle teammate.

A `/clear` keeps the session's effort level. So when the session runs at another level than its `launch` entry asks
(a typed `/effort` after its last start, or one the config changed), the restart posts its ask in `end` mode. The mod
holds it for the same reasons and the same band, then runs `teamrig hook clear-claim --end` and no `/clear`: the
restart ends the session's Claude Code and starts it again at its config's level, in the same tab when `teamrig open`
started it, else in a new tab. While a background shell of the session runs, which an end would take with it, the ask
stays a `/clear`.

Before it claims, the mod holds the `/clear` for the person at the tab, with `--hold` and its reason, so the restart asks again
`refresh.restartDelaySeconds` later. It holds while the prompt box holds a draft, or Claude Code will not read it.
It holds for `refresh.holdAfterActivityMinutes` (30) after the person's last key in the prompt box or prompt, typed or
sent through Remote Control; a background task's prompt does not count. It holds for 10 minutes after they press
Hold. Both times live in the session too, so the mod a `/reload-plugins` loads keeps holding (#919). Then a band above the prompt counts `refresh.countdownSeconds` (20) down: `teamrig: this session refreshes in
20 s, a fresh start from its handover`, with `1: Refresh now` and `2: Hold 10 min`, which a bare digit in an empty
prompt box presses. The `/clear` comes with the restart's first ask after the count. Refresh now has the next ask
claimed, unless a draft or a live helper holds it. Through each hold before the count the band says what holds the
`/clear`: `teamrig: this session refreshes from its handover; you were active in this tab, so it waits 30 min more`
(or `you pressed Hold`), counting the time left down, or `teamrig: this session refreshes from its handover once
nothing holds it: the prompt box holds an unsent draft` for a draft or a live helper. A live helper's hold also says
since when, `(since 14:05)` on the computer's clock: from the first ask it held. A draft or a hold of the person's
between leaves that time as it is, and so does a restart armed again; a turn, a prompt, or an ask with no live helper
starts it anew. Those bands draw their buttons
with no digit, so a digit typed into an empty prompt box stays the person's, and Refresh now only for the person's
own holds. A turn or a prompt the person sends hides the band, and so does a restart whose next ask is 45 s late; a
survey Claude Code shows takes its place; the terminal and the desktop app draw it. With both set to 0, only a draft holds the
`/clear`.

When the restart gave up on a helper that still lives, the band stays, with no button: `teamrig: the automatic refresh
gave up: 1 agent of this session still live: code-reader idle "Map the market-data pages" (since 14:05)`, and then the
command the person can type to refresh the session from its handover. The restart asks no more, so the mod looks at the
session's agents itself, as often as the restart asked. The band goes once none is live, at the next turn or prompt,
and in a new session. The mod a `/reload-plugins` loads keeps it. A restart that ended any other way leaves no band.

## The mod: the reload after an install

`claude plugin update` installs a new version, but an open tab runs the one it loaded until `/reload-plugins`. In
each interactive tab the mod reads Claude Code's `installed_plugins.json` (in the `plugins` folder that holds the
cache it runs from) when it loads and every 15 s after. Once an install that applies to the tab changed (a user-scope
one, or a project- or local-scope one for the tab's project: added, removed, or another folder, version or commit),
the file has read the same for 10 s, no turn runs (a subagent's included) and nothing in the plugin store changed
for 10 s, it runs `/reload-plugins` the way you would. The store is the plugin list, `known_marketplaces.json`, and
each install's plugin folder and folders: `claude plugin update` copies a version in over about 1.4 s and names it in
the list before the copy ends, and a reload during the copy loads only part of the plugin (T561: a tab ran without
teamrig's hooks for 15 h). A hold for it goes to Claude Code's debug log as `installing`. It runs at most one per 5
minutes and never two for the same installs, and keeps the last one in the session's state (`teamrig.reload`, typed
in `types/index.d.ts`), so the mod the reload loads keeps both. A refused
reload goes to Claude Code's debug log and is tried again 5 minutes later. A plugin loaded from a folder
(`--plugin-dir`) has no `installed_plugins.json` beside its cache and gets no reload; a Claude Code that does not
load mods leaves `/reload-plugins` to you.

## The mod: the wake on urgent work

An idle session sees new work only at its next prompt. In each interactive tab, every 15 s while no turn runs (a
subagent's included), the mod runs [`teamrig hook wake-check`](commands.md#teamrig-hook-wake-check) once the task
log or the session's asks folder (an urgent or `inbox add --wake now` line) changed, a batch fell due or 10 minutes
passed. It wakes the tab's session for a task it owns that another
session handed to it, raised, reopened or freed, whose waited-for time came, or whose approval its giver answered
(its own changes are not news), that it can go on with: open or in-progress, or waiting (a verifying task's proof
waits) with every wait cleared or answered, and, when never started, with every task it comes `--after` finished; at
`wake.priority` or more urgent (p1 by default), or at any priority once a time it waits for came or a task it waits
on finished, unless a rest below holds it. The wake names a cleared task as `(p2, waiting: every wait cleared)`,
and an answered one as `(p2, waiting: lead approved it)` or `declined it` (back to work on the answer's note), so the
session sets its next status. Held by its budget (past
its daily budget while the team has no room today), or in the budget's quiet hours unless its lift exempts it, only
p0 and p1 wake it. While the owner's daily meeting is open
the lead is not woken; the work waits for the first check after it.

Tasks handed within `wake.batchSeconds` (120) of the first wake it once, each task wakes it once, and wakes of one
session are `wake.minGapMinutes` (15) apart. Work there when the tab started or before a `/clear` is seen at its
first prompt. A closed session that [teamrig open](commands.md#teamrig-open) resumes in its last Claude Code session,
with teamrig's own first prompt to read its list, counts the open as its wake: only work handed after it wakes that
tab, `wake.minGapMinutes` after the open at the soonest. The mod sends the prompt through Claude Code's own call for one (`$.prompt.submit`), as the teamrig
plugin, so the session takes a turn of its own: nothing is typed into the terminal, and the prompt box and any draft
in it are left alone. The prompt and a toast name the tasks and the cost: about 27k W while the cache is warm, about
210k W once idle `messages.coldAfterMinutes` (60) or more, with its share of the week. Each wake is a line in
`state/wakes.jsonl`; a wake a prompt hook refused is logged there with its reason
([`hook wake-dropped`](commands.md#teamrig-hook-wake-dropped)); records over 14 days old move to `state/archive/`
([`teamrig compact`](commands.md#teamrig-compact)). `wake.enabled: false` turns it off. A session open
in two tabs at once is not woken (each tab's first check starts the count over), nor is a Claude Code that does not
load mods.

The day start: work already on an idle session's list wakes nothing, so a session idle since the night stays idle.
With `wake.dayStartUtc` set (`HH:MM` UTC, outside the budget's quiet hours; unset by default), each session with
work it can start, of any priority, and no turn since that time gets one wake that day, and a burst wakes each of
its sessions once when the lead starts it. A session that had a turn since is left alone; quiet hours, a hold by
its budget or nothing it can start delay the wake until they end. The root team's lead can move or skip a day's
start per team or session with [teamrig schedule set](commands.md#teamrig-schedule-set); a team or session the
schedule names takes its start over `wake.dayStartUtc`. The prompt names the moment, the work and the
cost; the wake log marks it with `moments`.

The day start and the Claude login, which every tab of the machine shares (the
[restore tracker](#every-session-the-restore-tracker) follows it): while the login is expired and nothing since its
last failure says it may work, the day start wakes no one, and the moments stay due until Claude Code's stored
credentials change (a `/login`, or a token refresh that worked) or a tab's answer shows the login works. With the
login working too, a moment wakes its tabs through one probe for the whole kit home, `<home>/restore/day-probe.json`:
the first tab due wakes alone, and the others wait for a reply that shows the login works, the first turn any tab
ends with an answer after the claim or a tool the probe's own tab runs. A login that expired overnight then costs one
failed turn, not a dozen stuck tabs. A waiting tab watches the probe's file and looks again each minute at the
latest; a probe with no reply in 5 minutes goes to the next tab due, and a probe tab whose wake did not turn (a
dropped prompt, or a restart that took it) claims it again with its first claim's time. Each claim and release is a
line in `restore/restore.log`: `day-probe: claimed by <team>/<session> (<tab>) for the moment at <time>, <why>`, then
`day-probe: released, <tab> ended a turn <n> s after the claim` (or `ran a tool`).

A tab stuck on an expired login (its last turn ended on `Login expired`) is checked before all else, and its turn is
sent on at a sign the login works. Once a tab's answer shows the login works again, every stuck tab is retried, 30
seconds apart; while the login is still expired but the stored credentials changed after its last failure, one tab
tests them and the others wait for its answer, or 5 minutes. A test that fails again moves the last failure past the
change, so nothing retries until the credentials change again, and a tab is retried at most once per sign. The prompt
names when its turn failed and the sign, and asks it to go on with that turn's work; its budget does not hold it,
since the turn was spent on before it failed. The wake log marks the wake with `retry`, and `restore/restore.log`
gets `login: retried <team>/<session> (<tab>), the login works again` (or `, which tests the renewed login`). Handed
work can still wake a stuck tab while the login is expired: that turn fails at once on `Login expired`.

A tab whose last turn ended on an API error a later try may not meet comes next: `server_error` (Claude Code's name
for a 5xx answer, no answer in time, or a network failure) or `overloaded`. Claude Code already retried the request
within the turn, so the check waits 1 minute after the failure before it sends the turn on, then 5 and 15 minutes
after the last retry (or a later failure), 3 retries in all. The tab's restore entry counts them, and its next good
turn or fresh start clears the count. An expired login and every other error are not retried this way. The
prompt names the error, when the turn failed and which retry it is; its budget does not hold it, and handed work
wakes the tab at the check after it. The wake log marks the wake with `retry: api`, and `restore/restore.log` gets
`api-error: retried <team>/<session> (<tab>), its turn ended on <error>; retry <n> of 3`.

A tab whose last turn stopped on the plan's usage limit (`rate_limit`, the five-hour or the weekly window) comes next.
No try passes before the limit resets, so the check holds the tab until a minute after the reset: nothing else wakes
it meanwhile, not handed work, urgent lines, the day's start or a poke. The reset comes from the tab's last status
line reading of the plan's windows (`budget.statusSnapshotDir`): the latest window read full, else the earliest still
to reset, since a reading taken before the stop may not show the window full yet; with no reading that resets after
the stop, the check tries an hour after it. The turn is sent on once per stop; a turn that stops on the limit again
(the other window was the full one) waits for its own reset. The wake log marks the wake with `retry: limit`, and
`restore/restore.log` gets `usage-limit: resumed <team>/<session> (<tab>), its turn ended on rate_limit`.

### Urgent lines

An urgent line is an inbox line its sender also posts as a wake ask, one file under `state/wake-asks/<session>/`:
the inbox line stays the record, and the ask makes it wake its receiver. The receiver's next wake check takes the
asks once the oldest is `wake.batchSeconds` old, so the lines posted together wake it once, and its prompt quotes
each line, one a line on the team's clock, before any work handed meanwhile. An ask whose line the receiver already
read or was shown goes at the next check unspent, so no later wake quotes that line again. `wake.minGapMinutes`, the
budget's hold and quiet hours do not hold them, since each is urgent by its sender's choice; the meeting's and the restart's holds
do, and the asks wait for the first check after them. The wake log marks such a wake with `asks`; an ask damaged or
in another format goes at the next check. A session busy in a turn is not woken for them: at its next tool call's
end (its own, not a helper's), `hook tool-end` shows it its new inbox lines, recorded as shown so its next prompt
does not repeat them, and takes its asks under the session's wake lock, so its turn's end wakes nothing for lines it
already saw; with a wake check holding the lock, the next tool end looks again. It records the lines only once it
printed them, so a hook run the AI CLI cuts short before that loses none: they show again at the next look. The idle
pass's close posts none: it tells no one, the session log holds it. With `open.idle.mode` on
the `cold-send` hook turns a message to a session teamrig closed into one for that session. The idle pass never
closes a session with one waiting; a closed session with one reopens at the next pass, ahead of every reopen for
work, with its lines quoted in its first prompt and taken once its tab opened.

An `inbox add --wake-by <time>` line posts a timed ask: it counts only from its time, and only while its line is
unseen, neither read nor shown; once the line was seen, the ask goes at the next check unspent. Until its time it
keeps no idle session open, so the idle pass may close the session meanwhile and reopens it at the first pass after
the time if the line is still unseen.

### The idle pass

With `open.idle.mode` not `off` (`on`, the default, or `dry-run`), `hook wake-check` also runs the team's
idle pass; in an AI CLI with no tab mod to run the wake check but a program to wake a session by
`hook stop` runs it at each turn's end instead, under the same once-a-minute lock. The wake check runs it right after it finds the tab's session and before the meeting's and the restart's holds, since the pass is
the team's and not this tab's wake; it needs `wake.enabled`. It runs at most once a minute across the team: the
check that claims `state/idle-pass.lock` runs it, and no check waits for that lock. With nothing changed, an idle
tab's mod asks every 10 minutes, so a quiet team's pass runs that often and its close comes up to 10 minutes past
`open.headroom.closeIdleMinutes`. It works out what
[`teamrig sessions --pass`](commands.md#teamrig-sessions) prints, keeps the pass's time and each session's step kind in
`state/idle-pass.json`, and appends to `state/idle-pass.jsonl` the steps whose kind changed, and every step once its
last pass record is an hour old (so a log silent for longer means the pass stopped), with the host's commit charge,
and a failure once until its error changes; records over 14 days old move to `state/archive/`. In `dry-run` it closes and reopens no one. In `on` it also
starts, hidden, the [`idle-close`](commands.md#teamrig-idle-close) of each session it would close and the
[`idle-open`](commands.md#teamrig-idle-open) of the one it would reopen (urgent lines first); each weighs its session again and logs its
own outcome; a close tells no one. A session in the owner's open booked meeting stays open however long it is
quiet, as [`teamrig close`](commands.md#teamrig-close) refuses it. A session it reopened counts as quiet from that
reopen at the earliest, even while its resumed tab has written nothing yet, so it is not closed again before it has
been quiet `open.headroom.closeIdleMinutes` since. The pass marks each act it started pending in `state/idle-pass.json` and starts none on that session
while the mark holds: 5 minutes, or until the session's step no longer asks for that act. An act that did not start
is logged as `FAILED to start` and held the same way. A failure of the pass never costs the tab its wake answer; a pass 15 minutes old or failed shows in `teamrig check` as
FLEET-STALE, a warning for the lead; a pass that never ran shows nothing, as a new team waits for its first idle tab.

A team whose pass closed its last session has no tab left to run its pass, so nothing of its own would reopen a
session once work is handed to it. A wake check whose own pass ran therefore also runs the pass of each other team
of its tree that went 5 minutes unrun, under that team's own mode, lock and state. Each of that team's sessions is
read and reopened in its `launch.<id>.project`, the team's `team.project`, else the folder its last close logged in
`state/session-log.jsonl`, never the calling tab's folder; with none of them known its reopen is logged `LATER` with
the key to set. A team whose pass fails this way is a `WARN` on the hook's stderr; the tab's wake answer and the other
teams' passes stand.

A session not running that teamrig did not close (its tab was exited by hand, or never reopened after a restart) is
`AWAY`: its person may have closed it, so work handed to it, a p0 too, leaves it shut. Only exempted work it can start
opens it: a task exempted from budget (`update --exempt`, or the import of an outside contributor's change request), one
holding that task's tracker ref, as the change request's review does, and the tasks those need first. Such a reopen goes
first in the pass, ahead of urgent lines, and opens the session as `teamrig open` does, never resuming the tab that was
closed by hand.

Work a session can start never keeps it open for good. A session quiet `open.headroom.closeIdleMinutes` with work it
can start, its last turn ended, is woken for that work first (`WAKE` in the log): in `on` an [urgent
line](#urgent-lines) from teamrig names its tasks, says how to be left alone (set a task it cannot move waiting on
what it waits for) and when it closes; in both modes the log keeps the line and `state/idle-pass.json` marks the
session woken for those tasks, and whether the line went out. That line is quiet: once the tab runs a turn after it
was posted (its transcript written since), it is spent and wakes nothing, so a tab that started working on its own
(a fresh start after a refresh, say) is never woken again by it; on an AI CLI whose transcript files teamrig does not
read (Antigravity CLI, OpenCode) it wakes as any urgent line. It stays open while that wake is under
`closeIdleMinutes` old; still quiet after, it closes as any idle session, and reopens when work is handed to it or a
line wakes it. In `on`, a wake whose line never went out (one marked in `dry-run`, or a post that failed) closes
nobody: once it is `closeIdleMinutes` old the session is woken again, a try at most each `closeIdleMinutes`. New work
it was not woken for, or a quiet spell that began more than `closeIdleMinutes` after the wake (it worked on), wakes
it again first. A task with a run of its own in the host queue (its label names the task) counts for nothing here:
the run's end wakes the session.

A tab held on a permission prompt runs no wake check of its own, so the pass watches for it too: a tab file in
`state/tabs/` that has asked for a permission for 10 minutes, its Claude Code still running, pages the owner once
through the same chat webhook an expired login pages ([alerts.pageWebhookFile] or [alerts.pageWebhookEnv], the team's
or a parent team's), naming the tab, since when, and the tool with at most three plain words of its command, never a
path or a value. `state/prompt-holds-paged.json` keeps the holds paged, so each pages once; a post that fails is
tried again at the next pass, and its problem is written to the hook's stderr. Answer the prompt in that tab.

A tab that crashed, was killed or went down with the host ran no end hook, so its tab file in `state/tabs/` still says
working. The pass removes that file once the process it names has ended and the session runs nowhere, and the pane
shows the session closed. With `open.idle.mode` off no pass runs, and such a file stays until the session starts again.

A reopened tab whose SessionStart hook has not written its session's record 5 minutes after the reopen loaded no
teamrig, as one opened while an install was copied, and [the hookless-tab check](#end-of-a-turn-hookless-tabs) cannot
see it. The pass logs each such reopen once as a `"kind": "hookless"` line in `state/idle-pass.jsonl` and, in `on`,
tells the lead with an [urgent line](#urgent-lines) (the delivery owner for the lead's own tab): `HOOKLESS api
(session alpha): reopened 01-08 10:00 UTC, and no teamrig hook has started in its tab in the 7 min since, so it gets no
inbox, guards or tab status: /exit that tab and run claude --resume <id> in its terminal` (`run teamrig open alpha`
for a tab that opened fresh). A line the inbox refused is logged with why, and not tried again;
`state/idle-pass.json` keeps each told reopen's time.

## The mod: the needs-you band

A tab that asks the user something (a permission prompt, a question or plan, an MCP form, a `Decision needed:` line)
is often not the tab the user is in. Each tab's hooks record what it asks in `<team>/state/tabs/<id>.json`, and in
every other tab of the team the mod runs [`teamrig hook needs-you`](commands.md#teamrig-hook-needs-you) once a file
its last answer named changes (a tab's ask, the team config), every 10 s while asks show, and at least every 10
minutes.
Each new ask shows once as a toast, `[team] name needs you: <text>`, and the newest one not dismissed shows as a band
above the prompt, `[team] name asks: <text> (+N more)` (the text cut at 100 characters; the count only when more
tabs ask), with Focus, which brings that tab to the front
([`hook needs-you-focus`](commands.md#teamrig-hook-needs-you-focus)), and Dismiss, which shows the next ask: plain
buttons with no digits, as the user may be typing. The band sits under a refresh's count-down and over a plugin
update's band, and goes once no tab asks. The team config's `needsYou` block sets it: `enabled` (default on)
[needsYou.enabled], `kinds` (default every kind but `error`) [needsYou.kinds] and `osToast` (default off: one OS
notification per ask, from one tab of the team) [needsYou.osToast]. While the owner's meeting is open the toast and
band still show, but Focus only for an ask about a p0 task.

## The mod: a scheduled meeting's notification

A meeting the owner booked with one session (`teamrig meeting schedule`) needs someone to look at its time. In each
interactive tab, every 30 s whether or not a turn runs, the mod runs
[`teamrig hook meeting-due`](commands.md#teamrig-hook-meeting-due) once the team's meetings file
(`<team>/state/meetings.jsonl`) changed, the next notice's time came or 10 minutes passed. A meeting tells of itself
in three stages, each once, set by the team config's `meetingNotices` block: `beforeMinutes` before its slot ("teamrig meeting M3 in 5 min", default 5), at its slot ("teamrig meeting M3
now", `atStart`), and `missedAfterMinutes` past its slot with no `meeting start` ("teamrig meeting M3 missed", default
5, raised up to 12 hours late, so a tab opened later that day still raises it). The CLI marks each stage sent under
the meetings lock, so one tab of the team sends it, and a tab that first looks late sends only the latest stage due.
Each goes to the channels the block keeps on: the OS notification (`osToast`: a Windows toast, a macOS banner or
`notify-send` on Linux) naming the session met, the topic, the length and the start command; the same as a toast in
the tab that sent it (`tabToast`), a missed alert's staying a minute, the longest Claude Code shows a toast; and for a
missed meeting one inbox line to the
team's lead (`leadInbox`). While another meeting is on anywhere in the tree (a booked one started, or a team's daily
meeting), the notice names it and offers the two ways on in place of the plain start: remind, `teamrig meeting move M3
--in <minutes>`, or switch, `teamrig meeting start M3 --switch`, since the owner meets one at a time. A notice starts nothing: the owner runs `teamrig meeting start M3` from any tab, which opens
it in the session met's tab. While no tab of the team is open, nothing is sent; a moved meeting sends its stages again.
While such a meeting is due at its slot and another is on, a band above the prompt names both, in the warning colour,
until the meeting is moved, started or dropped. In the lead's tab or the tab of the session it meets it carries Remind
in 5m, 15m and 30m (`meeting move M3 --in <minutes>`) and, where that session may end every meeting on, the switch
(`meeting start M3 --switch`), plain buttons with no digit, so a key typed in the prompt stays the person's. A press
runs its line as the person's own `/teamrig` line and toasts what it printed; the band then follows the meeting. Any
other tab's band says which tab moves or switches it. The band sits under the needs-you band and over an update's.
On Windows the toast runs in a hidden Windows PowerShell given a console of its own that never shows: without one,
as before 0.342.0, Windows PowerShell exits at once having run nothing, so no toast showed.

## The mod: the meeting's agenda panel

In the owner's daily meeting the cards went by in the chat, and the owner kept count of what was decided and what was
left. In each interactive tab, every 15 s whether or not a turn runs, the mod runs
[`teamrig hook meeting-panel`](commands.md#teamrig-hook-meeting-panel) once a meeting file or a register the
meeting covers changed, or 10 minutes passed. While the daily meeting is open, the tab of the team's lead that started
it, a sub-team's too, opens the "Meeting agenda" pane beside the chat. A header says how many cards are left and how
many are decided; then, with a gap between each part, come On the table (the first card still asked, in a rounded
box), Up next (the rest still asked, in the agenda's order) and Decided (each card decided since the meeting started,
`update <id> --decided`, with its decision). Each card gives its title, a one-line summary under it (its card's
question, else the task's description), and its id, dim, last; a section with no card is left out. In a tree of teams
it covers every team under that lead's, as `<team>/<id>`. At `meeting end` the pane closes. A booked meeting (`meeting start M<n>`) opens the same pane in the tab of the session it
meets, in any team, a sub-team's lead or a member too: its cards are the owner's cards among the meeting's `--tasks`
and the tasks they need first, the Improvements batch and a dedicated session's cards included, and it closes at
`meeting end M<n>` (or 4 hours after the start). Every other tab shows none. Closing the pane by hand keeps it closed
until the next meeting starts. `meeting.panel.enabled: false` turns it off.

## Meeting start: the spotlight

Unless a team sets `meeting.spotlight.enabled: false` (it is on by default), `meeting start` of the owner's daily
meeting dims every screen but the Windows Terminal window holding the lead's tab, so the owner's eye stays on it.
A hidden Windows PowerShell draws a black overlay at `meeting.spotlight.dim` opacity (0.1 to 0.9, 0.6 by default)
over the whole virtual screen, with a hole where that window is; every click goes through it and it never takes
the focus. It follows the window within a quarter second as it moves, and every 2 s reads the meeting file: it lifts
by itself at `meeting end`, when another meeting starts, or when the meeting lapses. `meeting start` prints one
`SPOTLIGHT` line naming the window and the log its errors go to (`<team>/state/logs/meeting-spotlight.log`), or a
`NOT SPOTLIT` line when PowerShell is missing or will not start. Off Windows, or when `open.terminal` rules out
Windows Terminal, it prints nothing, as the spotlight cannot run there. Nothing is typed into a
terminal; the tab's title and the meeting file's path reach the script as variables.

A scheduled meeting dims the same way: `meeting start M3` leaves lit only the window holding the session met's tab
and records the meeting in `<team>/state/meeting-spotlit.json`. It lifts at `meeting end M3` or its drop, when
another scheduled meeting starts, or 15 minutes past its booked length. Ending or dropping a meeting the file no longer names
lifts nothing.

One spotlight dims the host at a time, whichever team or meeting started it. Each start names itself in
`~/.teamrig/meeting-spotlight.json` (the meeting file it watches and that meeting's start), and a spotlight on already
lifts at its next 2 s check once that file names another: a scheduled meeting started during the daily one, or two
teams' meetings, never stack two dimming layers. A missing or unreadable file lifts nothing.

A message that breaks through the meeting hold (one starting CRITICAL, sent to the lead by another session) also
lifts the dimming, so the owner sees it at once. The cold-send hook records the last such break-through in
`<team>/state/meeting-breakthrough.json` (the meeting's start, when it went through and who sent it); at its next
2 s check the script hides the overlay for `meeting.spotlight.breakthroughSeconds` (10 to 3600, 120 by default),
then dims again while the meeting is still open. A break-through recorded in an earlier meeting lifts no later one,
and an unreadable file lifts nothing.

## The mod: the update notice

Claude Code does not check teamrig's marketplace for updates by itself, so a person ran an old teamrig or
teamrig-pane until they happened to update it. In each interactive tab, a minute after the mod loads and then every
10 minutes, the mod runs [`teamrig hook update-check`](commands.md#teamrig-hook-update-check). The CLI asks the network
at most every 6 hours across the machine, and the first tab to look claims that check, so tabs that look together ask
once: for a cloned marketplace, `git ls-remote` of its `origin` names the newest commit of the branch the clone is on
and of each branch, and only a commit not seen before is fetched, one commit deep and without file contents, into a
bare repository teamrig keeps under `~/.teamrig/updates/` (never Claude Code's own clone), which `git gc` keeps from
growing; a directory marketplace is read in place. The version is the `.claude-plugin/plugin.json` one in the folder
the marketplace's entry names: a relative `./` source in the marketplace's own commit, or the `path` of a `git-subdir`
source on the branch its `ref` names (`release` for stable, `preview`), since main runs ahead of every release
channel. A `git-subdir` source in another repository than the marketplace's (such as a marketplace cloned under a
repository's old name, before it moved to another owner) is read there, the host's install source, through a bare
repository of its own (`~/.teamrig/updates/<marketplace>.<plugin>.git`), on its `ref` branch or else the default
branch, and asked again at each network check. The answer is kept in
`~/.teamrig/updates/check.json`, and every other look reads that file only. A marketplace that cannot be asked
(offline, no access) keeps what was known, and nothing shows.

While a newer version than the installed one is published, the band above the prompt reads, in green,
`teamrig: teamrig 0.334.0 (stable) is out (you run 0.333.0)`, naming the release channel the version was read on
(`stable` for the `release` branch, `preview`; none off a channel's branch), with two buttons, plain and without
digits, so a key typed at the prompt never presses one:

- **Update** runs [`teamrig hook update-apply`](commands.md#teamrig-hook-update-apply): Claude Code's own
  `claude plugin marketplace update` and `claude plugin update`, so the install lands as `/plugin` would land it, then
  a toast naming the version installed; [the reload after an install](#the-mod-the-reload-after-an-install)
  then loads it in every open tab. It updates only a plugin the check tells of.
- **Dismiss** runs [`teamrig hook update-dismiss`](commands.md#teamrig-hook-update-dismiss): that version stays hidden
  in every tab until a newer one is out.

The band answers a press at once: `teamrig: updating teamrig to 0.334.0...` with no buttons while the install runs,
then `teamrig: updated to teamrig 0.334.0, reloading` for 30 s. A failed Update turns the band red with the reason and
Update to try again, and a toast says why too; a failed Dismiss shows a toast, and the band stays. Every 5 s the mod
dates Claude Code's `installed_plugins.json` (a file stat, no network): a change runs a check at once, so an update
made in another tab or by `claude plugin update` hides the band in every tab within seconds. The band waits while [the refresh's band](#the-mod-the-refreshs-clear)
is up, and nothing is typed into the terminal. A failed check goes to Claude Code's debug log only.

## The mod: the /teamrig command

In every session, a headless `claude -p` included, the mod adds `/teamrig <command> [args]`: it runs
[`teamrig hook slash-command`](commands.md#teamrig-hook-slash-command) with the text you typed, the tab's session
and where the line came from, and shows what the command printed as its output (at most 250 lines, then how many
were left out), with no model turn, so it costs no tokens. A read runs at once. A command that changes the team's
files runs only when you type it at the prompt or through Remote Control, never when another session, a channel
or `claude -p` sends it (REFUSED), and nothing runs where Claude Code set `$CLAUDECODE`, as only the mod's run of
the hook names where the line came from. Typed without `--session`, it shows the line with the tab's session and asks
first (`Run it` or `Cancel`), since the tab's session can come from an inbox read you meant only as a look. A
command is stopped after 180 s; `claude -p "/teamrig <command>"` ends with the command's exit code. `/teamrig`
alone prints the short help and these rules.

## End of a turn: model notices

The Stop hook also tells the user, in a MODEL line shown once per Claude Code session (a `/clear` starts over):

- when the session runs at another effort than its `launch` entry asks: `MODEL shop-web runs at high effort; the
  team config asks for model opus at xhigh effort: type /effort xhigh`;
- when Claude Code switched the session to another model after its safeguards stopped a reply, a switch it keeps
  for the rest of the session: `MODEL shop-web now runs model claude-opus-4-8, not claude-fable-5-1: Claude Code
  switched after its safeguards stopped a reply (cyber) and keeps it for this session; type /model claude-fable-5-1
  to switch back` (the `/model` names the `launch` model when there is one). This line comes for any session,
  with a `launch` entry or not, and not once the user has switched back.

The lines go to the user only, so they cost the session no context, and they come with `refresh.enabled` on or
off. Which lines a session was shown is kept in `state/model-notices/<id>.json`.

## End of a turn: a typed /effort becomes the launch effort

When you type `/effort <level>` in a team session's tab, or pick a level in the `/effort` picker, the Stop hook at
the end of its next turn writes that level to the session's `launch.<id>.effort` in the team config. A restore or a
restart then opens the session at it, and no MODEL line asks you to type the old level back. A tab closed right
after the `/effort`, with no turn after it, is written by `hook effort-writeback` at its SessionEnd. Each write:

- changes only `launch.<id>.effort`, under the config lock, and keeps the old file in
  `backups/config.effort-<id>.json`;
- is logged in `state/effort-changes.jsonl`: when, the session, the old and new level, and the typed entry;
- is told to the session's leader in its inbox, `shop-web effort high -> medium (a typed /effort at 14:50 IST),
  written to its launch entry in the shop config`: the team's lead, and for the lead itself the lead of the team
  above (a root team's lead is told itself);
- is shown to you: `EFFORT shop-web: the typed /effort medium is now its launch effort in the shop config (was high);
  a restore or restart opens it at medium`.

Only an `/effort` you typed in the session counts: not a helper's, a message from another session or a command
teamrig sent, and only one typed after teamrig first looked at the session, so an old `/effort` in a resumed
transcript never applies. A change to the session's level in the config wins over an `/effort` typed before it, and
a level the session no longer runs at (another `/effort` after it, the picker cancelled) is not written. A config
with a problem (`teamrig config validate`) is not written; the first turn after its fix writes the level. A log line
or an inbox line that fails is shown to you in its own line, and the written level stays. To undo a write, type the
old `/effort`.

## End of a turn: verify-by notices

The Stop hook also tells the user of each of the session's `verifying` tasks whose verify-by day (its due date, a day
on the team's clock) has come: `VERIFY T1 was to be verified by 10-14 (proof: the nightly run): done with the proof, or back to
in-progress`. It reads the task list only at the session's first stop of each UTC day, so a task is named once a
day until it is `done` or back `in-progress`, and a date moved to today after that stop waits for the next day.
A failed read leaves the line out. Which tasks were named today is kept in `state/verify-notices.jsonl`, which
holds only the current day.

## End of a turn: hookless tabs

A tab that runs without teamrig's hooks, as one left running across a plugin update, gets no inbox, no
guards and no tab status, and nothing in it says so. Every 10 minutes for the whole team, the Stop hook of any
team session reads the [restore files](#every-session-the-restore-tracker) of the team's sessions (a tab
`teamrig launch` started names its session; one started by hand is the session whose inbox it last read) whose
hooks last wrote over 30 minutes ago and checks their transcripts: one that changed in the last 30 minutes, and
over 30 minutes after that last write, is a tab working without its hooks. Each such tab gets one inbox line from teamrig to the lead, or to
the delivery owner (`roles.deliveryOwner`, on a team above when it names `<team>/<id>`) when it is the lead's own tab: `HOOKLESS alpha: its tab (host
session 0123abcd) worked 59 min past its last teamrig hook (hook 09:00 IDT, last reply 09:59 IDT), so it gets no
inbox, guards or tab status: /exit that tab and run claude --resume <id> in <folder>`, with the tab's full host
session id and the folder it started in; a time not on the line's day carries its date (`hook 10-20 16:37 IDT`).
Only a restart brings a tab's hooks back: a /reload-plugins does not. The
transcript of an idle tab also moves (a /reload-plugins, Claude Code's own notes), so only a reply of the model
counts as work. A tab is named again only after it had its hooks back. A tab on a teamrig older than `hook
tool-end` reads the same way during a turn of over 30 minutes, and the same restart fixes it. The check cannot see a tab that had no teamrig hook since it started (it has no restore
file), nor any tab while no tab of the team runs its hooks. `state/hookless.json` keeps the last check's time and
the tabs it named; a hook that finds the check running skips it.

## The daily budget: warnings and the helper gate

At each helper launch of a team session, with the budget on or off, the model gets rule 8's helper default. Claude
Code hands it over with the launch's result, so it speaks of the next helper: `teamrig rule 8: work in your own
session: a helper's tokens cost 2.2x yours [budget.subagentWeight], so start one only for parallel work or an
independent review, never to save tokens or for a build or test you wait on. Weigh the next helper the same
way.` With `budget.subagentWeight` at 1 or less it names no factor and allows a helper that keeps far more
tokens out of your context than it uses.

With `budget.enabled` on and the week's use known (from the [status line](commands.md#teamrig-statusline) or
`budget.weeklyLimitW`), the hooks watch each session's use today against its daily budget. At a turn's end the
Stop hook counts only this tab's new transcript lines and its subagents' (at most `budget.maxBytesPerHook` bytes)
and reads every other session's use as last stored. A turn that runs long is counted as it goes: after a read, edit
or shell call, the [loop nudge hook](#after-a-tool-call-the-loop-nudge) counts the tab the same way once its
transcript has grown a megabyte past what was last counted. Each line comes once, so most turns show none:

- as the session passes each of `budget.warnAtPct` (80 and 100 by default) of its daily budget, then every 25
  points more: `Budget: shop-web has used 1.1% of the week today; its daily budget is 1.0%. The team has used 4.2%
  of the week today, at or past its in-day pace of 4.0%, and the team is 10.3 points ahead of its pace line. The
  lead has an inbox line. More: teamrig budget`;
- when the session escalates with no new level: the team's room for the day runs out, or the team moves ahead of
  its pace line, while the session is past its budget;
- when quiet hours (`budget.quietHours`) begin, and when a lift from the lead starts or ends.

A session's daily budget is its part of the team's, and no session waits while the team has room. The team has
room today while everyone's use today (its sessions' and the use outside the team, which shares the weekly limit)
is below its in-day pace: today's use in quiet hours, plus today's allowance times the share of today's active time
gone by (quiet hours count at `budget.quietHours.paceWeight`, and the use in them at the rest of each hour; on the day
the week starts or the pace ends, only the part inside the week counts). The quiet-hour use has already lowered the
allowance, which is recomputed from what is left, so a night a lift worked through does not read as a morning past
the pace.
With `budget.pauseByPriority` on, a short day (what is left of the week gives the day less than the pace line plans)
funds the queued work in priority order, and a session none of it reaches has a daily budget of 0: its line reads
`its daily budget is 0.0% (paused)`. Room or not, only p0 work wakes it, keeps its idle tab open or sends it back to
work at a turn end, and once the team has no room it is held like any session past its part. The
lead, the delivery owner, the security reviewer, the tracker answerer and lifted sessions are never paused, and a
burst's floor still holds a paused session up.
Past its part while the team has room, a session is not held, and its line says so: `The team has room today: 2.0%
of the week used, below its in-day pace of 4.0%, so nothing more happens.` Past its part once the team has no room,
it is held, unless `budget.overAction` is `warn`: only p0 work wakes it or keeps its idle tab open, and it is escalated when `budget.escalate` is `session`, or, with
`session-and-fleet` (the default), only while the whole team is also ahead of its pace line. Then
`budget.overAction` applies:

| `overAction` | What happens |
| --- | --- |
| `warn` (default) | the lines only; nothing is held, so its wakes, its idle tab and the Stop hook's keep-working ask go on as with room left (a short day's pause still rests it) |
| `ask-lead` | the session's leader (the lead, or its sub-lead) also gets one inbox line a day, naming the lift command |
| `ask` | the leader's line, and each new helper launch is refused with its route (no teamrig hook asks a person) |
| `block` | the leader's line, and new helper launches are refused |

Under a leader's cut ([teamrig budget cut](commands.md#teamrig-budget-cut)), a session is held as soon as it is past
its part, whatever room the team has, and it is escalated whatever `budget.escalate` says: `Budget: shop-web has
used 1.1% of the week today; its daily budget is 1.0%. The lead cut it to its own daily budget until 03:00 IDT (the
end of the budget day). New helpers are refused. More: teamrig budget`. Its leader gets no inbox line, since a leader
gave the cut, and the model reads `you are past today's budget and the lead cut you to it until 03:00 IDT (the end of
the budget day)`. A stop (`--stop`) holds the session whatever its use: the wake check and the idle pass wake and
reopen it for p0 work only from the day's start, and past its part the model reads `the lead stopped you until ...`.

Once the week's use reaches `budget.targetPct` (99.5% by default), the week's stop holds every session until the
weekly reset, the lead, the security reviewer and the tracker answerer too, whatever `budget.overAction` says: only
blocker-priority tasks wake a session, keep its idle tab open or send it back to work, p0s and waited-on answers
included in the wait, and a new helper launch is refused unless the session has blocker work. The status line gives
the week's use as a whole percent, which may sit up to a point below the true use, so the stop reads the use inside
that percent: the meter log's figure when one is current, else the top of the percent (99% reads as 99.99%), so it
errs early, never late. Each session reads it
once a day: `Budget: The week passed its stop line: 99.6% used against budget.targetPct 99.5%, so until the reset at
Wed 03:00 IST only blocker-priority tasks run, in every session. shop-web has no blocker work: it finishes a merge or
release in hand and starts nothing else; new helpers only for blocker work. More: teamrig budget`. The last
`budget.reservePct` of the week is kept for those blockers; to run other work past the line, raise the task to
`blocker` or the line itself.

A session held by the daily cap or a plain cut, never a stop, quiet hours or a short day's pause, still wakes for
these tasks up to its configured wake priority, since a waited-on answer is never budget-held: a task another
session's active task waits on (`--waits task:T<id>`, in this register or another of the team tree); a task a
leader above its owner marked with [teamrig update](commands.md#teamrig-update) `--exempt`; and an outside person's
change request's work: the task `issue sync` writes for it, every task holding its ref, and every task one of those is
planned after. The same tasks start past their class's spent share of the week.

The budget never holds two sessions, as other work waits on them: the security reviewer (`roles.securityReviewer`,
when the team holds it itself) and the tracker answerer, who answers outside people on the team's issue tracker (its
connector's watcher key, else the holder of a service role with `issue close`; a team that names neither has none,
and the lead is not one by default). Past their part, under a cut or on a short day they wake, work and launch
helpers as if within it; only a leader's stop (`--stop`) holds them.

While escalated, the model is told with the next prompt, once per level and again after a refresh's fresh start: `teamrig budget: you are past today's
budget and the team has no room left today, and it is ahead of its pace line. Finish the step in hand and start
no new work items or helpers.
Never skip a test or check to save budget. The lead can lift it.` A sub-lead's session reads `Your leader <name> can
lift it.` instead, and the lead `As the lead, lift it only with a stop %.` Under `budget.overAction` `warn` the line
only reports the overrun and says no stop, a cut session's too: `... The budget only warns (budget.overAction warn),
so nothing is held: go on with your task list.` A session with an open or in-progress p0 task
reads `start no new work items or helpers, except your p0 work (T5): it goes on past the daily stop.`, and its
leader's line says it goes on with that work past the stop. An answer another session waits on is a blocker, so it
goes on the same way: the session's own open or in-progress task that another owner's waiting task names
(`task:<id>`), and another owner's waiting task that waits on its approval or decision (`approval:<id>`,
`decision:<id>`). It reads `except the answers other sessions wait on you for (T9): they go on past the daily stop.`
(both kinds together: `except your p0 work (T5) and the answers other sessions wait on you for (T9): they go on`).
The asks are read across the team tree: the team's own register, the register of every team below it, where a
waiting task names the session by `<team>/<id>` (`approval:app/security`) or waits on its open task, and the
requests (`teamrig exec request`) and runtime pins waiting on its review, its own team's and those of a team below
whose `roles.securityReviewer` names it (`app exec R3` in the line). A request counts once its dry run is logged
(at once with none) until the reviewer settles or escalates it; one that waits on the owner does not count. A
register or exec log that cannot be read adds no asks and never stops the budget. Each ask also adds a step to the
session's part of the day, up to 5.

In quiet hours, `budget.quietHours.action` applies to helper launches as well (`ask` or `block`; `warn` only
says the team rests), and the stronger of the two wins. Nothing else is ever held, so a fix in hand always
finishes. The lead's own helpers, those of a session a leader lifted (`teamrig budget lift`, always with a
stop %; a lift of its group does not count) and did not cut since, and those of a session with an open or in-progress p0 task or an answer another session waits on always go
ahead. What each session was shown is kept in `state/usage/warn/<id>.json`.

A burst ([teamrig burst start](commands.md#teamrig-burst-start)) comes the same way, once each. A session in it
sees `Budget: the lead started a surplus burst ...` at its next turn end and a line when it ends; its model is
told with the next prompt how to work in it (`teamrig burst: a surplus burst runs until ... Run up to 3 helpers at
once, on independent tasks only; give each edit in a repo its own worktree, and merge one change at a time.
Helpers run on your model and effort, never a cheaper model or lower effort, and never skip a test or check.`) and,
at its end, to finish the step in hand and start no new helpers. While it runs, the session's daily budget is at
least the burst's, so the warnings and the helper gate above count against that; quiet hours still apply, and a
lift wins over it. With no burst in force, the lead's model is told once a week when the surplus window is open
and the team's part of the week projected unused is enough: `teamrig burst: about 10.3% of the week is projected
unused at the pace end ...; preview one: teamrig burst start surplus --reason "<why>"` (with other teams on the
Claude account, `about 5.2% of the week, this team's part of the account's 10.3%, is projected unused ...`). The
hooks only suggest a burst; a person starts it.

A rush's model line adds its goal: `Work goal PROD's tasks, and the tasks under them, first (teamrig list --goal
PROD). While it runs the budget holds only report: the stop %, queue cutoffs, CPU gates and owner gates still
hold.` While a rush is in force the budget hook reads the team's holds as warnings, and once the week reaches the
rush's stop % it writes the rush's end record (`the week reached its stop %`), so the holds are back from the next
turn.

The poke: while a rush is in force, the mod's wake check ([the wake on urgent work](#the-mod-the-wake-on-urgent-work))
wakes a tab of a session in the rush, other than the lead, that has sat idle `[rush.pokeAfterMinutes]` minutes (5 by
default) since its last turn with a task of its own it can go on with (open or in progress, not waiting). The prompt
reads `Rush on PROD: this tab sat idle 5 min with work left ... Start or continue T12 (...) now`, naming the session's
top task of the goal, else its top task; the toast says the tab was poked, with the rush's goal, the idle minutes and the task, and
the wake log marks the line `poke`. A tab gets one poke per idle stretch: none again until it has a new turn. After a
poke, another comes only once something changed for the session since: a line posted to its inbox (a queued run's end
posts one), a register event on one of its tasks by another session (a new task, a handover, an answer), or a task it
can start that it could not then. Its own note or status write is no change, so a session that answers "nothing can
move" is left alone; the prompt says to set the task `waiting` with its reason (`--waits`). While a
queued step of the session runs (`teamrig queue`), the poke waits for it to end; a step only waiting in line counts as
idle. A task that a queued run of the session is for (the task id its label names), waiting or running, is passed over:
the poke names the next task with work left, or none, since that run's end line wakes the tab anyway. A shell the tab
runs in the background is not seen. No poke once the rush ends.

## Every session: the restore tracker

`hook restore-track` runs at each session start, prompt, turn end, API error (`StopFailure`) and session end,
in a team or not, and keeps one file per Claude Code session on the machine: `<home>/restore/sessions/<session
id>.json`. It holds the folder the session started in (`$CLAUDE_PROJECT_DIR`, which a `cd` or a worktree does
not move), its transcript, its Claude Code's process id, how it was started (`$CLAUDE_CODE_ENTRYPOINT`,
`$CLAUDE_CODE_SESSION_KIND`), its team and session when `teamrig launch` started it (a tab started by hand keeps
none, so a restore resumes it as it ran), and what it was doing at its last event: `working` from a prompt to
the end of that turn, `ready` after it, `error` after an API error.
A compaction's start changes nothing, since it comes mid-turn. `hook tool-end` writes the file too at a tool call's
end, at most every 5 minutes: a main-thread call marks the session `working`, and a helper's (which can run on past
its turn's end) keeps the state, so the file's `updatedAt` stays within minutes of a long turn's transcript while
the session's hooks run ([the hookless-tab check](#end-of-a-turn-hookless-tabs) reads that). An end the person or
Claude Code chose (`/clear`, a resume, a logout, an exit at the prompt) removes the file; any other end stamps `endedAt`, since
the shutdown may be what closed the terminal, and a Claude Code the shutdown killed leaves its last event
as it was. The restore after a reboot reads these files. The hook prints nothing, and on any error writes
nothing and lets the turn go on.

At a turn's end the hook also follows the Claude login, which every tab of the machine shares, in one file:
`<home>/restore/login.json`. A turn that ended on `Login expired` (the `StopFailure` error `authentication_failed`,
or, when the payload names none, the turn's last record in the transcript) marks the login expired and the tab
stuck; the next turn a tab ends with an answer marks the login working again and frees that tab. Each other tab
stays stuck until its own next answer, or for 2 days. The file is written under a lock, since a day-start wake
fails a dozen tabs in the same second, and each change goes to `restore/restore.log`: `login: expired, <tab> ended
its turn on Login expired`, one `login: <tab> ended its turn on Login expired` per other tab, then `login: works
again, <tab> answered`, each with how many tabs are stuck. A lock still busy after 5 seconds skips the login for
that turn, never the session's own file. The [wake check](#the-mod-the-wake-on-urgent-work) sends each stuck tab's
turn on once the login works, and the first reply after a day-start probe's claim (an answered turn end, or a tool
the probe's own tab runs) releases that probe, logged as `day-probe: released`.

A turn that ended on any API error keeps it in the session's file (`apiError`: the error, when, and the wake check's
retries since the last good turn), which a good turn end or a fresh start clears. When a turn fails again on
`server_error` or `overloaded` after the wake check's third retry, the hook logs `api-error: gave up on <tab>: its
turn ended on <error> after 3 retries`, and the tab waits for you.

At a session start the hook also keeps the launchers current after a plugin update. `<home>/bin/launchers.json`
names the newest plugin version that refreshed them; a start reads it once and goes on only when it runs a newer
version, so every later start costs that one read, and an older teamrig still running beside a newer one writes
nothing. The start that goes on takes the record's lock without waiting (the tabs of a restore starting together
leave it to one), reads the record again, and brings up to date what `restore install` and `statusline install` left:
a launcher whose text is older, the logon entry when it is set, and each `Restore Claude Sessions` shortcut, pointed at
the Node that runs the hook. It never adds one an install did not leave. Each change goes to `restore/restore.log` as
`launchers: <old> -> <new>: <change>`, and the record is written once all are done; a change that fails is logged as
`launchers: <old> -> <new>: FAILED <change>: <reason>; the next session start tries again` and leaves the record as it
was. The record also keeps what starts the restore, each part an install set up with the Node and launcher it
starts, and each shortcut of that name that starts something else, for `teamrig check` (RESTORE-DEAD,
RESTORE-STRAY). So on Windows that start reads the logon entry and the shortcuts even where it changes nothing,
once per version; when that read fails, the record stays as it was and the next start tries again.

A session start also installs the teamrig it runs into the kit home, so a host whose hooks point there runs it
next: it copies the plugin into `<home>/versions/<version>`, checks the copy against the plugin's integrity list,
and names it current. It keeps the two versions before it for `teamrig kit use` to roll back to. A start that runs
from the kit home already copies nothing, and one that finds another start copying (the `versions.lock` held) leaves
it to that one. A start of an older version copies it and keeps it, but the newer current one stays, logged as `kit:
<old> kept; current <current> is newer` and said at the start: ``teamrig <current> stays current; this plugin's <old>
is older and kept; `teamrig kit use <old>` moves to it.`` Each change goes to `restore/restore.log` as `kit: <old> ->
<new>: current`, or `kit: refused: <reason>` when the copy does not match its list. After `teamrig kit use <version>`
pinned an older one, the start keeps the newer copy but moves nothing, logs `kit: <new> kept; current pinned at
<old>`, and says so at every start: `teamrig pinned at <old>; <new> is installed; teamrig kit use --latest moves to
it.` A start that finds its kept copy damaged (a file or the integrity list changed since it was copied) copies it
again and always logs it, adding `; a damaged kept copy was copied again: <why>` to the line, or `kit: <version>
current; a damaged kept copy was copied again: <why>` when current stays as it was.

The log lines name a tab by its team and session: a launched tab's own, and for a tab started by hand those of the
session whose inbox it last read, the same session its title shows. The first failure of an expiry in a team's tab,
one started by hand included, also pages the owner, once per expiry: one line naming the tab and the time on its
team's clock, posted to the chat webhook of the tab's team or the first team above it that names one,
read from the file [alerts.pageWebhookFile] names (it wins: its first non-empty line, or the value of the key
[alerts.pageWebhookKey] names, so a secrets file of many keys is read in place) or the environment variable
[alerts.pageWebhookEnv] names; a URL that is not https pages no one. The post goes out after the lock is let go, so a slow chat holds up no other tab, and
logs `login: paged the owner through <team>'s alerts.<key>`; a failed one logs `login: the page to the owner failed
(<problem>); the next failure pages` and gives the claim back, so the next tab to fail pages. The log never holds the
URL or the file's path. With no team naming a webhook, nothing pages. Check it with `teamrig page test`, which posts
one line marked TEST; `teamrig doctor` flags a webhook that gives no URL (`page-webhook`).

## Every event: tab status

With `tabStatus.enabled: true` in the team config (`team create` writes it for a new team) and `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` in Claude Code's
environment (in `env` of `~/.claude/settings.json`; without it Claude Code writes its own title over the circle),
each tab of the team shows a colored circle before its title for what its session is doing:

| Circle | State | Set by |
| --- | --- | --- |
| green | ready for a prompt | a session's start (not a compaction's), a slash command typed (most end with no turn), a turn's end with no helper running, a `/compact` typed, and in a team session's tab the end of an automatic compaction that started on an empty prompt while it showed green (no turn end follows it) |
| yellow | working | a prompt, a tool call's end, a helper's start, an automatic compaction's end inside a turn (or in a tab that is no team session), and a turn's end while a helper or workflow it started still runs |
| orange | waiting on you | a permission prompt, a question (`AskUserQuestion`, not one the picker guard refuses), a plan to approve (`ExitPlanMode`), an MCP server's request (`Elicitation`) |
| blue | waiting on your decision | a turn's end whose last message has a line that starts `Decision needed:` (see below), until your next prompt; in a team session's tab, again at the end of an automatic compaction that started while it showed, with its ask |
| red | an API error | `StopFailure`; in a team session's tab, again at the end of an automatic compaction that started while it showed |
| purple | compacting | `PreCompact` |

After the circle comes the session's topic, the first of: the session's title (a `/rename` or Claude Code's
own), the first prompt typed (read from a transcript short enough to read whole), the prompt just typed, the
project folder's name, then `Claude Code`; at most 40 characters, longer ones cut with an ellipsis. A topic that
names one session of the team reads as its team and name, `[shop] web`. When the
refresh marks the tab (`refresh.tabTitle`), the circle goes before that mark (`[shop] web: type /clear`) instead.
At the session's end the title goes back to the terminal.

The decision circle needs no model guess: `hook stop` reads the turn's last message (Claude Code's
`last_assistant_message`, no transcript read) and shows blue when one of its lines, outside a fenced code block,
starts with `Decision needed:`, bare, in bold (`**Decision needed:**`) or as a heading (`## Decision needed:`);
the marker inside a sentence, quoted (`>`), in a list, indented or in other casing does not count. It wins over
a helper still running, since the question waits on you either way. With tab status on, core rule 9 has owner
questions carry that line, so a session that leaves a decision in its tab, and the lead that relays owner
decisions, ends its turn on blue; an ordinary turn end stays green.

`hook tab-status` sets it at every event but `Stop`, whose `hook stop` sets it with its own output, so each event
has one writer. It works in any tab of the team, a tab that is no session of it too, and prints nothing outside a
team, with either switch off, or on any error. It reads Claude Code's switch before any file, so with it off the
hook costs only a Node start per event; its timeout is 60 seconds (15 at `SessionEnd`). A background command or a monitor still running
leaves the tab green: only a helper keeps it yellow.

## Every turn: the turn log

So that a refresh never takes away what the person was reading, three hooks keep each team session's turns in
`state/turn-log/<session id>/<UTC hour>.jsonl` (`turnLog.enabled`, on by default), which the task pane shows:

- `hook inbox-reminder` (a prompt) writes the prompt sent. A prompt the wake check had that tab submit (its text
  kept in `state/wake/<id>.prompt.json` until a prompt of that tab matches it exactly, outer white space aside) is
  marked `from: teamrig`, so a wake never reads as the person's words.
- `hook stop` (a turn's end) writes the reply: the text of every model entry since the turn's prompt, read from the
  last MiB of the transcript, ending with Claude Code's `last_assistant_message` when the transcript does not hold
  it yet. A stop a hook sent back (the handover ask) ends part of a turn: the entry records the last transcript
  entry it took (`upTo`), and the turn's next stop starts after it, so no text is logged twice.
- `hook session-start` writes a `clear` entry after a /clear or a compaction, then removes every session's hour
  files that ended more than `turnLog.keepHours` (24) ago; it only lists folders.

Each line is `{v: 1, at, kind: prompt|reply|clear, text, claude, truncated?, upTo?, from?}`, `claude` the Claude Code
session id. `text` has secret shapes masked (the register's patterns and `register.secretPatterns`) and keeps at
most 64,000 characters, the end of a longer one; `truncated` marks that cut, or a reply whose turn began before
the part of the transcript read. A tab that is no session of the team writes nothing, and any error leaves the
turn as it was.

The same prompt hook also keeps where the person last typed, for the dedicated UI to follow: each prompt the person
sends in a team session's tab, with `turnLog` on or off, replaces `~/.teamrig/last-typed.json`, one file for every
team on the host, with `{v: 1, team, session, tab, at}` (`tab` the AI CLI session typed in). A prompt teamrig
submitted never moves it: a wake, or the first prompt `teamrig launch` passed to an AI CLI it started (a reopen,
refresh, rehire or restore), and the turn log marks either `from: teamrig`. Nor does one the AI CLI submitted itself,
such as its notice that a background task ended or another session's message. A failed write leaves the
turn log and the prompt as they were.

## A guard that cannot answer

Claude Code lets a tool call through when a `PreToolUse` command hook ends with any exit code but 0 or 2, or
outlives its timeout, so a guard that breaks would stop guarding with no sign. The guards that can refuse a call
(`push-guard`, `package-guard`, `secret-guard`, `db-write-guard`, `exec-guard`, `pass-record-guard`, `install-guard`, `service-role-guard`, `cold-send`,
`helper-gate` and
`picker-guard`) therefore run through `dist/cli/guard-main.js`, a runner that loads the CLI itself on a worker
thread and blocks the call (exit 2) when the guard:

- cannot load, from a missing or broken file of the install;
- throws, leaves an error unhandled, or its thread ends;
- gives no answer within 90 seconds, under its hook line's 120 second timeout, so the runner answers before Claude Code
  lets the call through. This holds for a guard stuck in work that never waits, such as an endless loop: the guard
  runs on its own thread, so the runner's clock keeps running;
- ends with an exit code but 0 or 2, or prints something other than its one JSON answer.

The 90 seconds stand on the hook line itself (`--answer-within 90`), beside the timeout they must stay under. A line
without that flag, as a hooks file an earlier teamrig setup wrote for another AI CLI has it, keeps 12 seconds under its
15 second timeout until `teamrig setup hooks --host <name> --yes` writes the file again. `guards.answerSeconds` in
the team config (5 to 90, 90 by default,
the owner's key) blocks a call sooner: it counts from the guard's start and only ever shortens the line's limit. Until
the guard has read the config, the line's own limit is the one that holds.

The runner runs nothing but a hook: its words must be exactly `hook <name>`, or `hook guards <name> ...` naming each
hook once, all of them hooks that can run in a set (the eight guards before `cold-send` above, `picker-guard`,
`readonly-allow`, `route-allow` and `sandbox-writer`), and any other
(`guard-main.js owner next ...`, `guard-main.js exec approve ...`) exits 2, saying "teamrig blocked this run", before
the CLI loads, so the guard entry is no second way into the CLI's commands.

A set runs its guards side by side in one process, on one load of the CLI and the team config, where each guard once
started its own Node.js and loaded the CLI again: a shell line ran four `PreToolUse` processes, now one. Each guard
loads only its own code: the set loads a guard's module when it runs that guard, and a guard run alone loads no other
hook's, so a call costs the start of the guards it meets, not of every hook. The set
answers as the host combines separate hooks: any guard's refusal refuses the call, with every refusing guard's
reason; else any allow; and every guard's notes are kept. A guard of the set that throws refuses the call, naming it
(`its <name> guard crashed (...)`), whatever the others said; `picker-guard`, `readonly-allow` and `route-allow`
print nothing on an error when they run alone, so in a set their throw is no answer and the others decide.
`sandbox-writer` answers last, only once every other guard answered and none refused, so it never runs a line another
guard would stop; its throw refuses the call. The time
limit is the set's, and its block line names every hook in it (`its guards push-guard, ... and route-allow gave
no answer within 90 s`). A hooks file written by an earlier teamrig, with a line per guard, still runs.

The model then reads `teamrig blocked this call: its <hook> guard <what went wrong>, and a guard that cannot answer
must not let a call through. Fix: ...` ([errors](errors.md#a-blocked-tool-call)). So a broken install blocks every
call those guards see (shell lines, reads, searches, edits, sends, helper launches and the question picker) until
an update of the teamrig plugin and a restart of the session. When an allow in the set throws, the call gets Claude
Code's own check; `hook tab-status` runs through the plain CLI and never answers for a call.

The runner cannot catch the process running out of memory, a broken `guard-main.js` or runner file, and a missing
Node.js.

## Permissions

teamrig changes Claude Code's permission settings only when you run `teamrig automode install` (the team's auto-mode
lines and teamrig's own allow rules below) or `teamrig permissions trim`. Past those rules, only the opt-in read-only
allow lets a call skip the prompt, and only a shell line it proves only reads.

- **Auto mode**: no settings entry is needed. In a hand test on Claude Code 2.1.300 with no user settings at all,
  the auto-mode classifier allowed every teamrig command it was given (43 calls: creating a team, adding and
  setting tasks, inbox lines, reads and lists, from Bash and from PowerShell, whether the user named the command or
  the session chose it from the team rules): none was denied or asked.
- **Default mode**: Claude Code asks before each `teamrig` command until it is allowed. `teamrig automode install`
  adds `Bash(teamrig <command> *)` and `PowerShell(teamrig <command> *)` to your user settings for each command that
  reads or writes only the team's files whatever its arguments, and whose words start no other command (`list`,
  `set`, `inbox add` and the like); every other command still asks. Never add one wide rule such as
  `Bash(teamrig:*)`: a prefix rule approves its command with any arguments before the classifier, so it would also
  approve `add --issue`, `budget lift` or `merge` with no question. In a hand test on Claude Code 2.1.301, a prefix
  rule given in a settings file and as `--allowedTools` let its commands run with no question while `git --version`
  was still asked.
- **The push guard** refuses on its own, whatever the mode: a push to a protected branch is refused with its route
  unless `pushGuard.pushToProtected` clears it.
- **The commit guard** refuses a git command run without the repository's hooks on its own, whatever the mode,
  unless `commitGuard.skipHooks` is `allow`.
- **The package guard** refuses an ad-hoc package run or an unvetted install on its own, whatever the mode, unless
  `packageGuard.adHocRunners` or `packageGuard.installs` is `allow`; an install through a linked
  `node_modules` whatever they say.
- **The secret guard** refuses a call that would print a secret, or holds one as text, on its own, whatever the mode,
  unless `secretGuard.secretReads` (a print) or `secretGuard.writes` (text) is `allow`.
- **The secret redactor** replaces a secret in a call's result on its own, whatever the mode, unless
  `secretGuard.redact` is `false`.
- **The db-write guard** refuses a line that writes to a database by hand on its own, whatever the mode, unless
  `dbWriteGuard.writes` is `allow`.
- **The exec guard** refuses a privileged command's review run as another session or the owner, any
  `exec` call through a client that is no install of the plugin or was changed, every `owner` and `hook` command, a shell fed its commands from a pipe, and a raw `gh` write on the team's repositories or read on their owners, on its own, whatever the mode
  or allow rules.
- **The read-only allow** (`readonlyShell.enabled`) lets a shell line that only reads run with no prompt in default
  mode too; it never asks or refuses, so in a mode that already allows the line it changes nothing.
- **The picker guard** (`pickerGuard.enabled`, on by default) refuses the question picker to every session and helper,
  the lead's own thread included, on its own, whatever the mode.
- **The prompt refusal** (`prompts.hookAsks: refuse`, the default) answers every permission prompt but the picker's and plan
  mode's exit, whatever raised it: a provably read-only line runs, a line with a rerun form is refused quoting it,
  anything else is refused.
