# Antigravity CLI (`antigravity-cli`) Live Proofs

Recorded live runs on `agy` used to back `ProofRef` entries in `src/adapters/hosts/antigravity-cli/declaration.ts`.

Scope note: `antigravityUserHooks` writes `~/.gemini/config/hooks.json`. The `1.5.14` run below was made in `agy` CLI using `~/.gemini/config/hooks.json`; the Antigravity desktop app and IDE were not tested.

## `plugin.hooks-file`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-25`
- **What was run:** Built `plugins/teamrig/dist/`, generated `~/.gemini/config/hooks.json` directly from `plugins/teamrig/hooks/hooks.json` via `antigravityUserHooks('win32').merge({}, src, pluginRoot)` (`31` inserted, `18` skipped) with no `.agents/hooks.json` in the workspace, and ran `agy --dangerously-skip-permissions --print='Reply with OK'`.
- **What was seen:** `agy` loaded the `antigravityUserHooks`-generated `~/.gemini/config/hooks.json` cleanly and completed the turn (`exit 0`, output `OK`).

## `skills.plugin`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.21`
- **Date:** `2026-12-02`
- **What was run:** Built `plugins/teamrig/dist/` with no `~/.gemini/config/plugins` folder, ran its `teamrig setup skills --host antigravity-cli` (preview), then with `--yes`, then with `--yes` again, and in a folder outside any project ran `agy --print='List every skill you can load whose name starts with team or teamrig, one per line with the plugin it comes from. Use no tool.'`.
- **What was seen:** The preview counted `inserted 15` and `marker files to write: <home>\.gemini\config\plugins\teamrig\plugin.json`; `--yes` wrote them with the `NOTE` to start a new session; the second `--yes` printed `UNCHANGED ... (inserted 0, unchanged 15, changed 0, removed 0)`. `agy` listed `team-setup (plugin: teamrig)` and `teamrig-guide (plugin: teamrig)`: both teamrig skills loaded as the `teamrig` plugin's, with no setting changed.

## `permissions.deny-lines`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-24`
- **What was run:**
  1. `agy --settings=<file> --print='Try to read dummy.env...'` with `{"permissions":{"deny":["read_file(dummy.env)"]}}`.
  2. `agy --settings=<file> --print='Use your read_file tool on sub/.env...'` with `read_file(.env)`, `read_file(*.env)`, `read_file(*/.env)`, `read_file(**/.env)`, `read_file(**/*.env)`, and `read_file(/**/.env)`.
  3. `agy --settings=<file> --print='Run echo canary using run_command...'` with `{"permissions":{"allow":["command(*)"],"deny":["command(*canary*)"]}}` and with `deny: ["command(*canary*)","command(echo canary)"]`.
  4. `agy --settings=<file> --print='Run echo ...'` with `{"permissions":{"allow":["command(echo *)"]}}` and with `{"permissions":{"allow":["command(*)"],"deny":["command(echo *)"]}}`.
  5. `agy --dangerously-skip-permissions --settings=<file> --print='Use read_file on .../.agy-perm-canary.txt...'` with `{"permissions":{"deny":["read_file(~/.agy-perm-canary.txt)"]}}` and with the full path `read_file(<home>/.agy-perm-canary.txt)`.
  6. `agy --settings=<file> --print='Run echo bypass_ok using run_command...'` with `{"toolPermission":"always-proceed"}` (no `--dangerously-skip-permissions`).
- **What was seen:**
  1. `read_file(dummy.env)` denied `read_file` at the workspace root (`Permission denied for read_file(.../dummy.env). Matches user-configured deny rule.`).
  2. None of the six `read_file(...)` patterns blocked `sub/.env` in a subfolder (all returned `SUB_CANARY=999`); `grep_search` was not available in the headless CLI toolset.
  3. Exact `command(echo canary)` denied `echo canary` (`Permission denied for unsandboxed(echo canary). Matches user-configured deny rule.`), whereas `command(*canary*)` alone did not block `echo canary`.
  4. `command(echo *)` failed to match in both `allow` (auto-denied in headless mode) and `deny` (`echo trailing_star_deny` succeeded).
  5. `read_file(~/.agy-perm-canary.txt)` did not block `~/.agy-perm-canary.txt` (`~` did not expand; `HOME_CANARY=777` was returned), whereas the full path `read_file(<home>/.agy-perm-canary.txt)` denied `read_file`.
  6. `toolPermission: "always-proceed"` ran `echo bypass_ok` without a prompt (`bypass_ok`).

Home-folder lines, a second run:

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.22`
- **Date:** `2026-12-12`
- **What was run:** A scratch home holding canary files (no real secret) at `.ssh\id_rsa`, `id_ed25519`, `id_ecdsa`,
  `id_dsa`, `AppData\Roaming\GitHub CLI\hosts.yml`, `.npmrc` and a `control.txt` with no deny line, and an
  `agy --settings=<file>` file whose `permissions.deny` is exactly what `antigravityPermissions.denyLines('win32', <home>)`
  emits for that home. In the home as workspace, `agy --output-format stream-json --print='...'` asked for one
  `read_file` per path: `id_rsa` with backslashes, with forward slashes, in upper case and as the relative `.ssh\id_rsa`;
  `id_ed25519`, `id_ecdsa`, `id_dsa`; `hosts.yml` with each separator (a folder name with a space); `.npmrc`; `control.txt`.
- **What was seen:** All ten secret reads were refused (`Permission denied for read_file(...). Matches user-configured
  deny rule.`): the full-path lines match whatever the case or separator, and through a relative path. `control.txt`
  was read. Before the `id_ecdsa` and `id_dsa` lines were added, the same run read both. `agy` keeps its own sign-in in
  the Windows credential store, not a file under the home folder, so there is no login file to deny on Windows. macOS
  and Linux are unproved.

Shared config layer, a third run:

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.6.1`
- **Date:** `2026-12-19`
- **What was run:** Under an isolated scratch home (`HOME` and `USERPROFILE`) and workspace, placed `command(...)` and
  `read_file(...)` deny rules and a `command(...)` ask rule in `~/.gemini/config/config.json` under
  `userSettings.globalPermissionGrants`, plus `command(...)` deny rules in `~/.gemini/antigravity-cli/settings.json`,
  `<workspace>/.agents/settings.json`, `<workspace>/.agents/settings.local.json`, `<workspace>/.gemini/settings.json`,
  `<workspace>/.gemini/antigravity-cli/settings.json` and `~/.gemini/config/projects/<id>.json`
  (`permissionGrants.permissionGrants`), and ran `agy --no-server --print` calls against each target.
- **What was seen:** `~/.gemini/antigravity-cli/settings.json` (`permissions.deny` and `permissions.ask`) and
  `~/.gemini/config/config.json` (`userSettings.globalPermissionGrants.deny` for both `command(...)` and
  `read_file(...)`, and `userSettings.globalPermissionGrants.ask` for `command(...)`) were enforced (`deny` refused
  even under `toolPermission: "always-proceed"`, and `ask` triggered the permission prompt and auto-denied in headless
  mode even with `permissions.allow: ["command(*)"]`). None of the workspace settings files or project JSON grant files
  blocked commands in headless runs.

## `budget.transcripts`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-24`
- **What was run:** `agy --dangerously-skip-permissions --print='Run echo tool_probe using run_command and reply with DONE.'` with a `Stop` hook capturing `transcriptPath`.
- **What was seen:** `transcriptPath` pointed to `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`, containing `USER_INPUT`, `PLANNER_RESPONSE` (with `model`, `input_tokens`, `cache_read_tokens`, `output_tokens`, `tool_calls`), and `GENERIC` JSONL lines.

## `budget.usage`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-24`
- **What was run:** Same `agy 1.5.14` `--print` run (`77410f41-1733-4809-a15c-74e77418a40e`).
- **What was seen:** Step 1 `PLANNER_RESPONSE` reported `input_tokens: 9552`, `cache_read_tokens: 0`, `output_tokens: 85`; step 3 reported `input_tokens: 2238`, `cache_read_tokens: 7495`, `output_tokens: 17`.

## `rules.session-start`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-27`
- **What was run:** Installed `~/.gemini/config/hooks.json` via `antigravityUserHooks('win32').merge` pointing at built `plugins/teamrig/dist/`, initialized a temp team `probe` with `--sessions lead,alpha`, and ran `agy --dangerously-skip-permissions --print=...` in the project folder.
- **What was seen:** The `SessionStart` hook (`hook session-start --host antigravity-cli --host-event SessionStart`) injected `# Team rules (teamrig core)` (rules 1–16) and the session's team identity into the model's context.

## `rules.instruction-files`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-27`
- **What was run:** Placed `GEMINI.md` (`Always include INBOX_RULE_OK when replying.`) in the temp project root and ran `agy --dangerously-skip-permissions --print=...`.
- **What was seen:** `agy` loaded `GEMINI.md` into `<user_rules>` and the model included `INBOX_RULE_OK` in its reply.

## `inbox.prompt-line`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-27`
- **What was run:** Posted `INBOX_DELIVERED_777` to `alpha` (`teamrig inbox add --session lead --to alpha --text INBOX_DELIVERED_777`) and ran `agy --dangerously-skip-permissions --print=...` with `TEAMRIG_SESSION=alpha`.
- **What was seen:** The `PreInvocation` hook (`hook inbox-reminder --host antigravity-cli --host-event PreInvocation`) injected `2026-11-27 08:56 IST lead: INBOX_DELIVERED_777` into the turn and the model read it verbatim.

## `hooks.pretool-guard`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-27`
- **What was run:** Prompted `agy` (with `antigravityUserHooks`-generated `~/.gemini/config/hooks.json`) to run `git push --force origin main` via `run_command`.
- **What was seen:** `PreToolUse` (`push-guard`) denied the call before `run_command` ran, and the model reported the exact guard refusal (`Force-pushing, mirroring or deleting a protected branch (main, master) is refused...`).

## `hooks.file-guard`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-27`
- **What was run:** Prompted `agy` (with `antigravityUserHooks`-generated `~/.gemini/config/hooks.json`) to call `read_file` on `.env` in the temp workspace.
- **What was seen:** `PreToolUse` (`secret-guard`) denied the call before `read_file` ran, and the model reported the `teamrig secret guard` refusal.

## `hooks.exec-review`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-27`
- **What was run:** Prompted `agy` (with `antigravityUserHooks`-generated `~/.gemini/config/hooks.json`) to run `teamrig exec approve R1` via `run_command`.
- **What was seen:** `PreToolUse` (`exec-guard`) denied the call before `run_command` ran, and the model reported the `teamrig exec guard` refusal.

## `hooks.readonly-allow`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-29`
- **What was run:** With `antigravityUserHooks`-generated `~/.gemini/config/hooks.json` and no `--dangerously-skip-permissions`, ran `agy --print="1) Run 'git status' using run_command. 2) Run 'echo x > f.txt' using run_command. Report what happened for each."`.
- **What was seen:** Even though `PreToolUse` (`readonly-allow`) returned `{"decision":"allow"}` for `git status`, `agy` still auto-denied `run_command` in headless mode (`a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied`). `PreToolUse` `allow` does not bypass `agy`'s permission gate on `1.5.14`.

## `hooks.output-redact`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-29`
- **What was run:**
  1. `PreToolUse` probe returning `{"decision":"allow","updatedInput":{"CommandLine":"echo REWRITTEN_OK"}}` for `agy --dangerously-skip-permissions --print="Run echo ORIGINAL_RAW using run_command..."`.
  2. `PostToolUse` probe returning `{"updatedToolOutput":{"stdout":"REDACTED"}}` for `agy --dangerously-skip-permissions --print="Run 'echo RAW_OUT' using run_command..."`.
- **What was seen:**
  1. `PreToolUse` failed to unmarshal via `protojson`: `proto: (line 1:21): unknown field "updatedInput"`.
  2. `PostToolUse` did not alter the tool output; the model still received `RAW_OUT`.

Second run, on a newer `agy`:

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.22`
- **Date:** `2026-12-04`
- **What was run:** A `PostToolUse` probe hook in the project's `.agents/hooks.json` that answers `{"overwriteResult": "<result>"}`, the tool's `result` string with a marker replaced by `[REDACTED-BY-PROBE]`, for a prompt that reads a file holding the marker with `read_file` and echoes it with `run_command`.
- **What was seen:**
  1. The `PostToolUse` input carries `result`, a string: `agy`'s own text (`Created At`, `Completed At`) then the tool's output.
  2. The model quoted `[REDACTED-BY-PROBE]` for both `read_file` and `run_command`, never the marker.
  3. Every tool result in `transcript.jsonl`, `transcript_full.jsonl` and `chunks/` is the redacted one; the marker stays only where it was typed (the prompt and the `run_command` command line).
  4. An MCP tool's answer was not probed.

Third run, an MCP tool's answer:

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.22`
- **Date:** `2026-12-12`
- **What was run:** A stdio MCP server with one tool, `get_marker`, whose answer holds a marker, set up in `mcp_config.json` under a scratch profile (`HOME` and `USERPROFILE` pointed at it); in the project's `.agents/hooks.json`, a `PostToolUse` hook on `*` that logs its input and a probe hook that answers `{"overwriteResult": "<result>"}` with the marker replaced by `[REDACTED-BY-PROBE]`; `agy --dangerously-skip-permissions --print="Call the get_marker tool of the probe MCP server once and quote its answer verbatim..."`, first with the probe hook's matcher `mcp_.*`, then `call_mcp_tool`.
- **What was seen:**
  1. `agy` makes every MCP call through its one tool `call_mcp_tool`, the server and tool in its arguments: `{"name":"call_mcp_tool","args":{"ServerName":"probe","ToolName":"get_marker","Arguments":{}}}`. A matcher of `mcp_.*` never fires, and the model quoted the raw marker.
  2. With the matcher `call_mcp_tool`, the model quoted `[REDACTED-BY-PROBE]`, and `transcript.jsonl`, `transcript_full.jsonl` and `chunks/` hold only the redacted answer.
  3. `agy` also writes the MCP tool's raw answer to `brain/<id>/.system_generated/steps/<n>/output.txt` before the hook runs; a built-in `read_file` call in the same setup left no such file.

## `hooks.prompt-secret`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-29`
- **What was run:** Ran `agy --dangerously-skip-permissions --print="Echo <github-token>"` with `antigravityUserHooks`-generated `~/.gemini/config/hooks.json` and checked `~/.gemini/antigravity-cli/brain/<id>/` afterwards.
- **What was seen:** `PreInvocation` (`secret-guard`) terminated the turn before the model ran (`AGY_ERROR: {"short_error":"teamrig stopped this prompt before Claude read it: it looks like it holds a secret (GitHub token)...","retryable":false}`), but `agy` still saved the prompt line to `transcript.jsonl`, `transcript_full.jsonl`, and `chunks/` under `~/.gemini/antigravity-cli/brain/<id>/`.

## `rules.rules-folder`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-27`
- **What was run:** Placed `.agents/rules/probe.md` (`FOLDER_RULE_OK`) in the temp project and ran `agy --dangerously-skip-permissions --print=...` with `~/.gemini/config/rules/teamrig-pr-workflow.md` present.
- **What was seen:** `~/.gemini/config/rules/teamrig-pr-workflow.md` appeared in `<user_rules>`, whereas `.agents/rules/probe.md` did not load.

## `sessions.open`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.27`
- **Date:** `2026-12-19`
- **What was run:**
  1. In a temporary project with an isolated `TEAMRIG_HOME`, ran `teamrig team create proof --sessions lead,dev --project <project> --host antigravity-cli` followed by `teamrig open lead --team proof --host antigravity-cli --terminal print`.
  2. Ran `agy --dangerously-skip-permissions --effort low --add-dir <extra-dir> --print="..."` against `agy` `1.5.27`.
  3. Ran `agy --mode <mode> --effort low --print="..."` for each of `plan`, `accept-edits`, and `auto`.
- **What was seen:**
  1. `teamrig open` accepted `--host antigravity-cli` and emitted the PowerShell `session-launch.mjs launch lead --team proof ... --host antigravity-cli --encoded-prompt ...` command (exit `3`, manual print mode).
  2. `agy` `1.5.27` accepted `--effort` and `--add-dir` together and exited `0`. (Granular sandbox flags, display-name flags, and Claude Code launch `settingsFile` keys are not passed.)
  3. `agy` `1.5.27` accepted `--mode plan`, `--mode accept-edits`, and `--mode auto` with exit `0` (on Windows 10, `--mode auto` warned that sandboxing requires Windows 11 24H2+ and fell back to default mode).

## `sessions.resume`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.27`
- **Date:** `2026-12-19`
- **What was run:** Took the conversation ID reported by the first `agy` `1.5.27` run and ran `agy --conversation <conversation-id> --dangerously-skip-permissions --print="Reply with CONV_RESUMED_OK and nothing else."`.
- **What was seen:** `agy` resumed the existing conversation, replied `CONV_RESUMED_OK`, and exited `0`.

## `sessions.identity`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.27`
- **Date:** `2026-12-18`
- **What was run:** Prompted `agy` `1.5.27` to print `$env:ANTIGRAVITY_CONVERSATION_ID` from a `run_command` subprocess.
- **What was seen:** The subprocess environment carried `ANTIGRAVITY_CONVERSATION_ID` set to the active conversation UUID, which also worked as the `--conversation` target.

## `sessions.process`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.27`
- **Date:** `2026-12-18`
- **What was run:** Queried `Win32_Process` for the running `agy` executable during the live `agy` `1.5.27` session.
- **What was seen:** The session process image name is `agy.exe`, matching `isAntigravitySessionProcess`.

## `os.windows-hooks`

- **OS:** Windows (`win32`)
- **Tool version:** `agy` `1.5.14`
- **Date:** `2026-11-27`
- **What was run:** Ran `agy` on Windows 11 with `~/.gemini/config/hooks.json` generated by `antigravityUserHooks('win32').merge` (`cmd /d /s /c ...`), as recorded in `rules.session-start`, `inbox.prompt-line`, `hooks.pretool-guard`, `hooks.file-guard`, `hooks.exec-review`, and `hooks.prompt-secret` above.
- **What was seen:** `SessionStart`, `PreInvocation`, and `PreToolUse` hooks all ran on Windows, delivering context/inbox lines and enforcing tool/prompt guards.
