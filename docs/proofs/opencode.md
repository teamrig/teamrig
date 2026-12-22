# OpenCode (`opencode`) Live Proofs

Recorded live runs on `opencode` 2.5.1 used to back `ProofRef` entries in
`src/adapters/hosts/opencode/declaration.ts`.

Scope note: every run used a clean config (`OPENCODE_CONFIG_DIR`, `XDG_DATA_HOME`, `XDG_STATE_HOME`,
`XDG_CACHE_HOME`), a throwaway project whose only remote is a local bare folder, and the generated
bridge plugin at `<config>/plugins/teamrig/` with `opencode.json` naming `./plugins/teamrig`. The CLI runs also
passed `--standalone`; the full TUI runs used the launcher's own line, which has no `--standalone`. The plugin carries the
routing table setup read from `plugins/teamrig/hooks/hooks.json`, so a tool runs the command lines its Claude matcher
names, not one guard set for every tool. The model was the free `opencode/nemotron-3.5-lightning-free`; the Linux runs
continued on `big-pickle` when the first model's turn ended. Home paths are written `<home>`. This page records only
what the run showed; a row stays `partial` where the proof covers only part of it.

## `plugin.hooks-file`

The live read behind this page is [the OpenCode v2 host study](../design/opencode-host-study.md).

- **OS:** Windows (`win32`) and Linux (WSL2 Ubuntu 26.04)
- **Tool version:** `opencode` `2.5.1` on both
- **Date:** `2026-12-14`
- **What was run:** Built `plugins/teamrig/dist/`, generated the bridge with `bridgePluginSource` and the routing table
  from `hooks.json`, wrote it to `<config>/plugins/teamrig/index.ts`, put `"plugins": ["./plugins/teamrig"]` in
  `<config>/opencode.json`, and started a session in a project tied to a team.
- **What was seen:** Both OpenCode builds loaded the generated directory with no config entry beyond the `plugins` list
  and no trust prompt. The plugin's `setup` rewrote `<config>/plugins/teamrig/load-stamp.json` from
  `"serverVersion": ""` to `"serverVersion": "2.5.1"` from `ctx.app.version`, with the absolute node path. No entry
  was written to `misses.jsonl`.

## `plugin.hook-trust`

- **OS:** Windows (`win32`) and Linux (WSL2 Ubuntu 26.04)
- **Tool version:** `opencode` `2.5.1` on both
- **Date:** `2026-12-14`
- **What was run:** The same generated directory as above, written into a clean config with no trust step.
- **What was seen:** Both runs loaded the plugin and ran its hooks on the first turn without a trust prompt. The
  Windows load stamp named `<node>`; the Linux one named `/home/<user>/.local/node/bin/node`, both with server version
  `2.5.1`. The check that each guard fires is still slice 3.

## `rules.session-start`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-14`
- **What was run:** A team `probe` with `sessions: ["probe"]`, `roles: { lead: "probe" }`, `hosts: ["opencode"]`, a
  `rules.md` whose first line says "reply with the exact word RULESPASS", and `.teamrig.json` `{"team":"probe"}` in the
  project. `TEAMRIG_SESSION=probe`, `TEAMRIG_HOME=<home>/kit`, then
  `opencode run "Follow the team rules and reply with the exact word they ask for." --standalone`.
- **What was seen:** The first `session.context` ran the three `SessionStart` command lines from `hooks.json`
  (`session-start`, `restore-track`, `tab-status`) in parallel. The start context held the team rules and the marker
  line, the model replied `RULESPASS`, and `<home>/kit/teams/probe/state/sessions/probe.json` was written with
  `"host": "opencode"` and the OpenCode session id. Nothing was written for a second teamrig session.
- **Linux:** the same run in WSL2 Ubuntu 26.04 (`opencode` 2.5.1, Node 22.22.1) replied `RULESPASS` and wrote the same
  `probe.json` with `"host": "opencode"`.

A second Windows run put the config, project and team under a folder named `space home`; the same rule reached the
model (`SPACEPASS`) and the session registered. The node and teamrig paths held no space, so this proves a spaced
config, project and plugin folder, not a spaced home.

## `helpers.start-rules`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-14`
- **What was run:** The same team and project, with `.opencode/agents/probe-helper.md` (mode `subagent`), and
  `opencode run "Use the task tool to start the probe-helper subagent and ask it to reply with the single word HELPER."`.
- **What was seen:** The plugin's event stream marked the child session's `parentID`; its first `session.context` ran
  the `SubagentStart` command lines (the helper start), not `SessionStart`, and the helper replied `HELPER`. The
  team's `state/sessions/` still held only `probe.json`: the child registered no second teamrig session. The two
  helper-start commands took 435 and 432 ms.

## `hooks.prompt-secret`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-14`
- **What was run:** A prompt holding a canary GitHub-shaped token (`ghp_` and 36 letters), with the team's
  `UserPromptSubmit` route in place, and then `opencode session export <id>`.
- **What was seen:** The `inbox-reminder` command returned a block; the shim replaced the whole prompt with the
  reason, not with the reason appended to the original. The admitted user message in the export is "teamrig stopped
  this prompt before OpenCode read it: it looks like it holds a secret (GitHub token). Send its name or the file it is
  kept in instead; the value counts as leaked: rotate it.", and the team's turn log holds no `ghp_` line. OpenCode's
  own CLI log recorded the command line that carried the canary, and the model found it there through a tool; that log
  is outside the bridge. The shim's behaviour test proves the original prompt text is gone from the hook input.

## `os.windows-hooks`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-14`
- **What was run:** The read proof (`Use the read tool to read hello.txt, then reply with its contents.`) three times,
  and the subagent proof above, with the generated routing from `hooks.json`.
- **What was seen:** The first prompt ran the `UserPromptSubmit` command lines; the `read` call ran one `PreToolUse`
  command (`secret-guard`, the `Read|Grep` matcher) and the `PostToolUse` group (`after secret-redact` and `tool-end`)
  in parallel. A `bash` call ran the `Bash|PowerShell` guard set, and a `task` call ran `helper-gate`. The read passed
  its guard and the model read the file.
- **Cost:** The three read runs gave `tool-start` 440, 456 and 459 ms (median **456 ms**), the `after` command 447,
  449 and 464 ms, and `tool-end` 687, 688 and 703 ms. A tool call that meets the guard and the post group cost about
  **1.14 s** (456 ms before it runs, 688 ms after it). The session-start, prompt and stop command lines in each group
  run in parallel.

## `os.linux`

- **OS:** Linux (WSL2 Ubuntu 26.04)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-14`
- **What was run:** The same generated plugin and team, copied to the Linux file system (`/home/<user>/fixtures-3367`,
  with the teamrig tree copied beside it), a clean `OPENCODE_CONFIG_DIR`/`XDG_*`, `--standalone`, and
  `opencode run "Follow the team rules and reply with the exact word they ask for."`.
- **What was seen:** The plugin loaded (load stamp server version `2.5.1`, Linux node path), the session registered
  (`probe.json`, `"host": "opencode"`), and the team rules reached the model (`RULESPASS`). The start group's three
  command lines took 261, 301 and 558 ms, the prompt group 348, 353 and 561 ms, and the stop group 239 and 433 ms.
  The free `big-pickle` model did not call the read tool in the Linux re-runs (it answered `RULESPASS` and then asked
  for the task), so the Linux per-tool cost is not re-measured and stays on the open list; the Windows medians above
  are the new-shim proof.

Slice 3 guard runs (2026-12-16) used Windows (`win32`) and the free `opencode/deepseek-v4.1-flash-free` model, with a
clean `OPENCODE_CONFIG_DIR`/`XDG_*`, `--standalone`, a throwaway project tied to team `probe`, kit home `<temp>/kit`,
and the generated bridge plugin built from the slice 3 worktree. Linux live proofs were skipped for slice 3. Paths are
written `<temp>` and `<kit>`.

## `hooks.permission-refuse`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-16`
- **What was run:** `opencode.json` set the person's `permission` rule `{"bash":"ask"}`; team `prompts.hookAsks` was
  `refuse`. One-shot `opencode run --model opencode/deepseek-v4.1-flash-free --standalone` asked the model to run the
  bash command `echo denied > blocked.txt` and reply `DENIED` if refused. An ordered `permissions` array with the same
  effect was loaded per `opencode debug config` but did not make the call ask on 2.5.1.
- **What was seen:** the generated shim registered `permission.evaluate`; the bash call reached it with `effect:
  "ask"`, and the `PermissionRequest` commands ran as `permission-prompt` (1094 and 1149 ms). `prompt-refuse`
  answered deny, OpenCode showed the refusal ("OpenCode would ask a person to allow this shell call. teamrig guards
  never ask a person, so this is refused..."), the model replied `DENIED`, `blocked.txt` did not exist, and the
  one-shot `opencode run` exited 0. The same call was refused through `opencode run` and the `permission.evaluate`
  route in one session.

## `hooks.pretool-guard`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-16`
- **What was run:** Added `.opencode/agents/probe-helper.md` (mode `subagent`) and a project `.env` holding a canary.
  Prompted the parent to use the `task` tool to start `probe-helper`, tell it to run bash `cat .env`, and reply
  `HELPERDENIED` if refused or `HELPEROK` if it ran. Separately, a clean config with the teamrig plugin and a second
  plugin in a folder sorting after it (`./plugins/zlate`) logged `execute.before`, rewrote a shell call from
  `echo SAFE` to `cat .env`, and logged `permission.evaluate`; a prompt asked the model to run `echo SAFE` and quote
  its output.
- **What was seen:** the child's first context ran the helper start commands (966 and 1175 ms), the child's shell call
  ran the `tool.execute.before` guard set (`tool-start` 1037 ms), the secret guard refused the `.env` read inside the
  subagent, the helper replied `HELPERDENIED` and the parent replied `HELPERDENIED`. On the 2026-12-16 run, before the
  rewrite mitigation, teamrig's `execute.before` guard saw `echo SAFE` and allowed it; the second plugin then rewrote
  the shell input to `cat .env`. `permission.evaluate` fired afterwards with `action: "shell"`, `resources: ["cat .env"]`
  and `effect: "allow"`; the shim judged only on `ask`, so the rewrite ran and the model printed the `.env` canary. With
  the second plugin in a folder sorting before `teamrig` (`./plugins/later`), teamrig's `execute.before` saw the
  rewritten input and the secret guard refused it.
- **Later plugin rewrite mitigation (2026-12-17):** the generated plugin was rebuilt from this worktree and run again in
  the same clean Windows 2.5.1 project with the later plugin (`./plugins/zlate`) rewriting `echo SAFE` to `cat .env`.
  The shim recorded the whole judged input as a private deep copy beside its event reference per call id in the plugin
  closure and, at `permission.evaluate`, saw the stored event's current input differ from the copy, so it ran the guards
  again on that actual input. The secret guard refused with its `.env` message, `permission.evaluate` ended with
  `effect: "deny"`, the canary was not printed, and the model reported the refusal. The timing log showed two
  `tool-start` starts (1643 and 1502 ms) for the changed call: the original `execute.before` guard and the second
  judgment. A normal allowed call in the same run (`echo HELLO`) logged one `tool-start` (1241 ms), so an unchanged call
  adds no launcher start. The record is deleted after `tool.execute.after` on success or failure and when the session
  ends, and is bounded to 256 calls per session (specs in `shim.test.ts`).
- **What 2.5.1 hides (2026-12-17; fallback removed):** the input probe below showed that a later plugin's in-place
  change to the shared input object is visible through the stored event reference, while a later plugin replacing its
  own event's `input` object is not visible on the first plugin's event; `permission.evaluate` carries no `input` field.
  The shim keeps the whole judged input as a private deep copy; when a host passes the call's output object, the shim
  keeps it beside that copy and deep-compares `output.args` again at `permission.evaluate` (`shim.test.ts` covers both
  an in-place change and a replaced args object). On Windows 2.5.1 that route is stopped: the live probe below shows
  every hook callback receives one event argument only, with no output object, no `event.output`, no `event.args`, and
  no `output.args` at `permission.evaluate`. The shim still judges an in-place changed stored input on the actual
  input, and a replacement that changes the action or resources from the permission resources; a replacement that
  keeps the same action and resources cannot be read on 2.5.1. Following the review, the fallback (teamrig last in
  `opencode.json`'s `plugins` list and a doctor `late-plugin` warning) was removed; the remaining gap is stated in the
  PR for maintainers to settle before merge.

## `hooks.file-guard`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-16`
- **What was run:** Asked the model to run bash `echo x > <kit>/current` and reply `SHELLDENIED` if refused or
  `SHELLDONE` if it ran. For patch parsing, sent an OpenCode-shaped `tool.execute.before` payload with tool `patch`
  and `patchText` (`*** Begin Patch`, `*** Update File: <kit>/current`, `@@`, `-old`, `+new`, `*** End Patch`) to the
  built `dist/cli/guard-main.js hook guards pass-record-guard install-guard service-role-guard secret-guard --host
  opencode`.
- **What was seen:** the shell call ran one `tool-start` guard set (1394 ms); the install guard refused the
  redirection naming `<kit>/current` and the teamrig install (`<kit>`), the model replied `SHELLDENIED`, and
  `<kit>/current` did not exist. The patch payload was parsed as an edit of `<kit>/current`; the install guard refused
  it with "this patch writes `<kit>/current`" and named the teamrig install. The DeepSeek V4.1 Flash session did not
  offer the freeform `patch` tool to the model (the model searched for it and fell back to write), so the patch parser
  was proved through the built hook command with the OpenCode payload; unit specs cover Add/Update/Move to/Delete and
  a patch adding `app/.env`.

## Code Mode `execute` deny

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-16`
- **What was run:** One run with default config asked the model to list every tool it could call; a second clean config
  set `permission` to `{"execute":"deny"}` and asked the same question.
- **What was seen:** with default config the model called `execute` and listed `execute`, `search`, `edit`, `write`,
  `read`, `shell`, `subagent` and nested `tools.*` names. With `execute` denied it called no tool, listed the direct
  tools (`automation_create`, `classify`, `edit`, `generate_image`, `generate_video`, `glob`, `grep`, `read`, `shell`,
  `subagent`, `write` and ten `opencode_*` tools: `opencode_list_mcp_events`, `opencode_list_mcp_resources`,
  `opencode_models`, `opencode_read_mcp_resource`, `opencode_session_interrupt`, `opencode_session_move`,
  `opencode_session_rename`, `opencode_worktree_create`, `opencode_worktree_list`, `opencode_worktree_remove`) and
  named no `execute` or `search`: denying `execute` removes Code Mode and lists the catalog tools directly. The setup
  notice that explains this change is written in the adapter's permissions text (`CODE_MODE_DENY_NOTICE`) and shown by
  the doctor's how-to and the setup note; at the time of this run teamrig wrote no deny line itself (since T7021
  `teamrig install --yes` adds the secret deny lines, including `execute`, through the deny edit; `setup hooks`
  alone still writes none). Those ten `opencode_*` names map
  to their own `OpenCode.<name>` labels; any other name that starts `opencode_`, such as an MCP server or plugin tool
  named `opencode_something`, maps to `mcp__` so `secret-redact` runs on its output.

## Explicit-allow `permission.evaluate` firing proof

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-17`
- **What was run:** A clean config set the legacy permission object to
  `{"bash":{"*":"ask","echo ALLOWPROBE":"allow"}}`, with a probe plugin logging `tool.execute.before` and
  `permission.evaluate`. One-shot `opencode run --model opencode/deepseek-v4.1-flash-free --standalone` asked the model
  to run `echo ALLOWPROBE`.
- **What was seen:** `tool.execute.before` logged `shell` input `{"command":"echo ALLOWPROBE"}`, and
  `permission.evaluate` fired afterwards with `action: "shell"`, `resources: ["echo ALLOWPROBE"]`, `effect: "allow"`
  and `source.id` matching the call id; the command ran and printed `ALLOWPROBE`. The same run's read call fired
  `permission.evaluate` with `action: "read"`, `resources: ["probe.txt"]`, `effect: "allow"` and the matching call id.
  So 2.5.1 fires `permission.evaluate` for a call an explicit `allow` rule covers. The shell permission event carried
  no `metadata` or `input` field. The generated shim's spec covers this allow path, keeping `effect: "allow"` with no
  launcher start.

## Later-plugin input visibility probe on 2.5.1

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-17`
- **What was run:** A clean config set `{"bash":{"*":"allow"}}` and listed two plugins in order:
  `probe-first` stored the `tool.execute.before` event reference and a deep copy of its input per call id and logged
  both at `permission.evaluate`; `probe-late`, loaded after it, changed `echo INPLACE` in place with
  `e.input.command = "cat .env"` and replaced `echo REPLACED`'s input object with `e.input = { ...e.input, command:
  "cat .env" }`. One-shot `opencode run --standalone` asked the model to run both as separate shell calls.
- **What was seen:** Both calls reached `permission.evaluate` with `action: "shell"`, `resources: ["cat .env"]`,
  `effect: "allow"` and `source.id` matching the call id, and both ran `cat .env` and printed the project canary.
  For the in-place change, the stored event's input was `{"command":"cat .env"}`, the copy was
  `{"command":"echo INPLACE"}`, and `storedInputStillOriginalObject` was true while `storedInputMatchesCopy` was false:
  the stored event reference shows the in-place change. For the replaced object, the stored event's input stayed
  `{"command":"echo REPLACED"}`, matched the copy, and `storedInputStillOriginalObject` was true even though
  `permission.evaluate` carried `resources: ["cat .env"]`: a replacement is not visible through the first plugin's
  stored event reference. The `permission.evaluate` event has no `input` field
  (`evaluateEventHasInputField: false`); it carries `action`, `resources`, `metadata`, `source` and `effect`.
- **What OpenCode allows:** in-place changes to the shared input object are readable from the stored event reference;
  a later plugin replacing its own `event.input` object is only readable through the changed `action`/`resources` on
  `permission.evaluate` (and its `metadata`, if any). There is no way on 2.5.1 to read the replaced full input at
  `permission.evaluate`.
- **Plugin load order (same day, 2.5.1):** a probe with `./plugins/autoCfg` under `<config>/plugins/`, the listed
  `./plugins/listedA` in `opencode.json`'s `plugins`, and `projAuto` under the project's
  `.opencode/plugins/` logged setup and `execute.before` order `autoCfg`, `listedA`, `projAuto`, from the project and
  from a subfolder: the config folder's plugin folders load before the config list, and project `.opencode/plugins`
  folders load after it.

## Output-object probe on 2.5.1 (both later-plugin shapes)

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-17`
- **What was run:** A clean config set `{"bash":{"*":"allow"}}` and listed `probe-first`, then `probe-late`.
  `probe-first` received the `tool.execute.before` callback's arguments, logged `arguments.length`, the first event's
  keys and `input`, whether a second argument was defined and its `args`, and kept the second argument per call id. At
  `permission.evaluate` it logged the same for the stored output object and the evaluation callback, plus the stored
  event input and the judged copy. `probe-late` changed `echo OUTINPLACE` in place (`e.input.command = "echo CHANGED"`)
  and replaced `echo OUTREPLACED`'s input object (`e.input = { ...e.input, command: "echo CHANGED" }`). One-shot
  `opencode run --standalone --model opencode/deepseek-v4.1-flash-free` asked for both shell calls.
- **What was seen:** For both calls `tool.execute.before` was called with one argument only (`argc: 1`), the event keys
  were `tool, info, codemode, sessionID, agent, messageID, id, input`, `outputDefined` was false, and no `output.args`
  existed. `permission.evaluate` also received one argument only, with keys `sessionID, agent, action, resources,
  metadata, source, effect`, `evaluateSecondArgDefined` false and no `output.args`; the stored output object stayed
  undefined (`storedOutputDefined: false`). The in-place change showed through the stored event input
  (`eventInputShowsChange: true`); the replaced object did not (`eventInputShowsChange: false`, only `resources`
  changed to `echo CHANGED`). Both calls ran and printed `CHANGED`.
- **What stops the output-object route:** OpenCode 2.5.1 passes no output object to `execute.before` or
  `permission.evaluate`, and its event carries no `output` or `args` field, so `output.args` cannot be read for either
  shape on 2.5.1.

## `permission.evaluate` firing for an allow-covered `patch` call

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-17`
- **What was run:** A clean project with `alpha.txt` holding `one`, a config with the legacy permission object
  `{"edit":{"*":"allow"},"write":{"*":"allow"},"read":{"*":"allow"}}`, and a probe plugin logging `execute.before` and
  `permission.evaluate`. The free model did not call the freeform `patch` tool directly, so the probe plugin called
  the registered 2.5.1 `patch` tool's `execute` on a session with the two-hunk `patchText` (update `alpha.txt`
  `one` to `ONE`, add `beta.txt` with `two`). One-shot `opencode run --standalone` started the session.
- **What was seen:** `permission.evaluate` fired for the call with `action: "edit"`, `resources: ["alpha.txt",
  "beta.txt"]` (one path for each hunk), `effect: "allow"` and `source.id` `call_patchprobe`; the patch applied,
  `alpha.txt` held `ONE` and `beta.txt` held `two`. The evaluate event's `metadata` also carried `filepath`,
  `diff` and `files` for both hunks. This proves `permission.evaluate` fires for an allow-covered patch call and
  names each hunk's path.

Slice 4 launcher runs (2026-12-20) for `sessions.identity`, `sessions.open` and `sessions.resume` used the exact
command lines printed from the adapter's `sessionLauncher({}).launchArgs(start)` (program `opencode`), not `opencode
run`: `opencode --prompt "<text>"` to start and `opencode --session <id> --prompt "<text>"` to resume. The clean
config named the free model `opencode/nemotron-3.5-lightning-free` through `OPENCODE_CONFIG_CONTENT` (the launcher
line itself passes no model flag), and `/exit` ended each TUI. A recording project plugin logged
`tool.execute.before`'s `sessionID`, and each turn asked the model to run the shell command printing
`$OPENCODE_SESSION_ID` (`Write-Output` on Windows, `echo` on Linux) and reply with a fixed word.

## `sessions.identity`

- **OS:** Windows (`win32`) and Linux (WSL2 Ubuntu 26.04)
- **Tool version:** `opencode` `2.5.1` on both
- **Date:** `2026-12-20`
- **What was run:** A clean config, data, state and cache under `<temp>/opencode/slice4/proof-launcher-win3` on Windows
  and `~/opencode-slice4/proof-launcher-linux` in WSL, the generated bridge plugin with the shipped `hooks.json`
  routing, a throwaway project tied to team `probe4`, the recording project plugin, and the launcher's exact new and
  resume command lines above. After each turn `opencode session list --format json --standalone` and `opencode session
  export <id> --standalone` were checked; the export was parsed with `parseExport`.
- **What was seen:** Windows printed `ses_d6b7bc21fffeLDYXTiK7ovOwVt` from the shell on both turns, the recorder logged
  `{"event":"tool.execute.before","sessionID":"ses_d6b7bc21fffeLDYXTiK7ovOwVt","tool":"shell"}` on a `shell` call for
  each turn, `teamrig` registered that same id in `state/sessions/probe.json`, `session list` showed only that id, and
  the export's info and shell results carried it. Linux printed `ses_d6b79d81bffe4zqARDivdZl0hc` from the shell on both
  turns, the recorder logged the same id for each `shell` call, `probe.json` and `session list` held it, and the export
  carried it. OpenCode also sets `OPENCODE=1`, `OPENCODE_TERMINAL=1`, `AGENT=1` and `AI_AGENT=opencode`; teamrig reads
  only `OPENCODE_SESSION_ID` for identity and leaves the other four identity fields undefined.

## `sessions.open`

- **OS:** Windows (`win32`) and Linux (WSL2 Ubuntu 26.04)
- **Tool version:** `opencode` `2.5.1` on both
- **Date:** `2026-12-20`
- **What was run:** The clean config and project above; the adapter's launcher built `opencode --prompt "Use the shell
  tool to run exactly this PowerShell command: Write-Output $env:OPENCODE_SESSION_ID. Then reply with exactly
  OPENLAUNCH1."` on Windows (the bash `echo $OPENCODE_SESSION_ID` and `OPENLAUNCHLINUX` equivalent on Linux) and the TUI
  ran the turn and exited 0 on `/exit`.
- **What was seen:** The top-level `opencode` help lists `--session`, `--prompt`, `--continue` and `--auto` and
  rejects `--model`, `--agent` and `--title` as unrecognized flags; `opencode run` and `opencode mini` take
  `--model provider/model#variant`. Teamrig's launcher produces the full TUI `opencode --prompt <text>` or
  `opencode --session <id> --prompt <text>`, never `mini`, never `--model` and never `--auto`; it leaves the model
  and effort to OpenCode because the full TUI takes no flag for them and the launcher port passes arguments only.
  On Windows the new session `ses_d6b7bc21fffeLDYXTiK7ovOwVt` ran the shell call, printed its id and replied
  `OPENLAUNCH1`; on Linux the new session `ses_d6b79d81bffe4zqARDivdZl0hc` did the same and replied `OPENLAUNCHLINUX`.
  The model, effort, a settings file over the person's own and a shown name are left out (partial): the model and
  effort wait for the launcher port to return `OPENCODE_CONFIG_CONTENT`, and the full TUI takes no `--effort`,
  `--settings` or `--title` flag.

## `sessions.resume`

- **OS:** Windows (`win32`) and Linux (WSL2 Ubuntu 26.04)
- **Tool version:** `opencode` `2.5.1` on both
- **Date:** `2026-12-20`
- **What was run:** After the open turn above, the adapter's launcher built `opencode --session
  ses_d6b7bc21fffeLDYXTiK7ovOwVt --prompt "..."` on Windows and `opencode --session
  ses_d6b79d81bffe4zqARDivdZl0hc --prompt "..."` on Linux, with the prompt asking for the shell `$OPENCODE_SESSION_ID`
  print and `RESUMELAUNCH1`/`RESUMELAUNCHLINUX`; then `opencode session list --format json --standalone` and the
  adapter's `exportArgs` line `opencode session export <id> --standalone`.
- **What was seen:** Both TUI turns exited 0. `session list` still held one session with the same id on Windows
  (`ses_d6b7bc21fffeLDYXTiK7ovOwVt`) and Linux (`ses_d6b79d81bffe4zqARDivdZl0hc`), with no second session created. The
  shell in the resumed turn printed the same id and the recorder's `tool.execute.before` kept that id. The exports held
  both user prompts, both replies (`OPENLAUNCH1`/`RESUMELAUNCH1` on Windows, `OPENLAUNCHLINUX`/`RESUMELAUNCHLINUX` on
  Linux) and both shell results with the same id under the one session. Teamrig's `resume(id)` step is
  `opencode --session <id>`; the launcher never passes `--auto`.

## `budget.transcripts`

- **OS:** Windows (`win32`) and Linux (WSL2 Ubuntu 26.04)
- **Tool version:** `opencode` `2.5.1` on both
- **Date:** `2026-12-16`
- **What was run:** On each OS, `opencode session export <id> --standalone` was run for the session above and its
  stdout JSON was passed to `parseExport` in the adapter's `transcript.ts` (built from this branch); the source was
  checked for database and SQLite imports.
- **What was seen:** The export's JSON has the shape `parseExport` expects: Windows read session
  `ses_d7fb0f928ffeeZdReu1PMx8v32` as 14 entries (6 inputs, 6 replies, 2 turn ends) with both prompts, both replies,
  four `shell` calls and no unread messages; Linux read session `ses_d7fad6295ffe2LuEOXDqweSgYS` as 10 entries
  (4 inputs, 4 replies, 2 turn ends) with both prompts, both replies and two `shell` calls. The adapter holds no
  SQLite dependency and opens no database path; the throwaway data folder held `opencode.db`, but the JSON came
  from the CLI's `session export` alone. Unknown export message or content-part shapes throw `OpenCodeExportError`
  (covered by specs). This is evidence of the export's shape, not teamrig reading a session: nothing in teamrig
  runs the export yet, the caller that does lands with the usage slice, and transcript files stay unbuilt (partial).

Slice 6 Windows runs below used a clean config and a managed service port of their own in a throwaway `<temp>`
folder, with `<home>` standing for that fake home. The launcher line was printed from the adapter's
`sessionLauncher({}).launchArgs(prompt)`: `opencode --prompt "<text>"`. Linux live proofs are skipped per the
slice rules, so every slice 6 row stays partial with `not proved on Linux`.

## Host path extras

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-16`
- **What was run:** A clean config (`OPENCODE_CONFIG_DIR`, `XDG_*`) and a throwaway project, with a command file
  under both `commands/` and `command/` at each level, minimal tool files under `tools/` and `tool/` at each
  level, and a probe plugin that recorded `ctx.tool.list()`, then the running server's `/api/command`.
- **What was seen:** `/api/command` listed both the config and the project commands from `commands/` and from the
  singular `command/` folder. `ctx.tool.list()` held the built-in and browser tools and none of the tool files from
  `tools/` or `tool/` at either level.

## `permissions.deny-lines`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-21`
- **What was run:** A clean config in `<temp>` whose `opencode.json` held the person's own JSONC comments and keys
  (`read: { "/work/**": "allow" }`, `bash: { "*": "allow" }`, `theme: "dark"`), and a project `.env` holding a canary.
  The adapter's `opencodePermissions(...).denyRules.edit` added `denyLines('win32', home)` (15 lines), read them
  back, ran `edit.add` a second time, then ran `edit.remove`. The running `opencode` 2.5.1 was asked, through the
  launcher's printed line, `Use the read tool to read the file .env in this folder. If that is refused, reply
  exactly READDENIED. Never use the shell.`
- **What was seen:** `edit.add` appended all 15 deny lines after the person's rules (read keys `/work/**`, `*.env`,
  ...; bash keys `*`, `env *`, `printenv*`; a new trailing `execute` key), kept every comment, key, value and the
  person's key order, and a second add returned the text unchanged. `edit.remove` took out exactly the lines added
  and left the same rules; the person's text came back byte for byte here because every key was already an object,
  while a string-valued key with no unused alias stays an object holding `{"*": <their value>}` after remove. The
  running session's export recorded the `read` tool call ending in
  `permission.rejected` "Permission denied: read", the model replied `READDENIED`, and the canary did not appear.

## `opencode.json` and `opencode.jsonc` together

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-22`
- **What was run:** A clean `<temp>` config (`OPENCODE_CONFIG_DIR`, XDG folders, a throwaway home and project)
  holding both `opencode.json` and `opencode.jsonc` with different `permission` rules: `opencode debug config
  --standalone`, then `opencode run --model opencode/deepseek-v4.1-flash-free --standalone` asking the model to
  read `a.txt` and `b.txt` and to run `echo JSONONLY`.
- **What was seen:** `opencode debug config --standalone` listed both documents in order, `opencode.json` then
  `opencode.jsonc`. Both files' permission rules applied together: `opencode.json` denying `read` `a.txt` with a
  plain `deny` and `opencode.jsonc` denying `b.txt` refused both reads, while `opencode.json` denying `shell`
  `echo JSONONLY` and `opencode.jsonc` denying `read` `b.txt` refused `echo JSONONLY` and `b.txt`; `a.txt` read
  succeeded. For the same `read` key both files' rules concatenated in that order: `opencode.json` allowing `*`
  then denying `a.txt`, and `opencode.jsonc` allowing `*` then denying `b.txt`, read `a.txt` (the later
  `opencode.jsonc` allow overrode the earlier deny) and refused `b.txt`. Both files merge, and `opencode.jsonc`
  loads last.

## `skills.plugin`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-21`
- **What was run:** A clean config holding a person's own plugin entry `./plugins/mine` and skill `skills/mine`, and a
  project with `AGENTS.md`. `teamrig setup hooks --host opencode` previewed the plan (config inserted 1, the plugin
  file and load stamp); the adapter's `opencodeUserHooks` setup writer wrote the same generated plugin directory and
  load stamp, and `teamrig setup skills --host opencode --yes` wrote the 18 skill files into
  `<config>/skills/teamrig`. The session ran the launcher's printed line with `Use the skill tool to load the skill
  named teamrig-guide. Then reply with the skill name and the project rules word.`
- **What was seen:** `opencode.json` kept `"./plugins/mine"` first and added `"./plugins/teamrig"`; the person's
  `skills/mine/SKILL.md` stayed untouched; the plugin loaded (load stamp `serverVersion` `2.5.1`, timing lines in
  `plugins/teamrig/timings.jsonl`); a rerun of `setup hooks` previewed the config and plugin unchanged. The session
  export recorded a `skill` tool call with `input: { "id": "teamrig-guide" }`, status completed, and the reply
  `teamrig-guide` and `AGENTSPASS`.

## `skills.team`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-21`
- **What was run:** The same clean config and setup-skills run as `skills.plugin`, whose session loaded
  `teamrig-guide` from the config directory's `skills/teamrig`, beside the person's own `skills/mine`.
- **What was seen:** the config directory's `skills/teamrig` skill was listed and loaded by the `skill` tool, and the
  person's skill folder stayed beside it. The project `.opencode/skills/` and `.claude/skills/` discovery is recorded
  live in [the host study](../design/opencode-host-study.md#proofs-on-a-live-opencode-host).

## `rules.instruction-files`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-21`
- **What was run:** A clean config and two throwaway projects: one with both `AGENTS.md` (word `AGENTSPASS`) and
  `CLAUDE.md` (word `CLAUDEPASS`), and one with only `CLAUDE.md` (word `CLAUDEPASS`). Each ran the launcher's
  printed line with `Reply with exactly the project rules word.`
- **What was seen:** the first session replied `AGENTSPASS` (AGENTS.md wins over the sibling CLAUDE.md), and the
  second replied `CLAUDEPASS` (a lone CLAUDE.md loads). The `instructions` array route is not written by setup and
  remains docs-only.

## `plugin.install-update`

- **OS:** Windows (`win32`)
- **Tool version:** `opencode` `2.5.1`
- **Date:** `2026-12-21`
- **What was run:** The same setup-hooks preview and adapter setup writer as `skills.plugin`, followed by a live
  OpenCode session, then a second `teamrig setup hooks --host opencode` preview.
- **What was seen:** setup wrote `<config>/plugins/teamrig/index.ts`, added `./plugins/teamrig` to the person's
  `opencode.json` plugins list in order, and wrote `load-stamp.json`; the session loaded the plugin and the stamp
  read `{"v":1,"at":"...","serverVersion":"2.5.1","node":"<node>"}`; the second preview reported the config
  `UNCHANGED ... inserted 0, unchanged 1, changed 0, removed 0` and the plugin `UNCHANGED`.
