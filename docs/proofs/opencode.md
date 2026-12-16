# OpenCode (`opencode`) Live Proofs

Recorded live runs on `opencode` 2.5.1 used to back `ProofRef` entries in
`src/adapters/hosts/opencode/declaration.ts`.

Scope note: every run used a clean config (`OPENCODE_CONFIG_DIR`, `XDG_DATA_HOME`, `XDG_STATE_HOME`,
`XDG_CACHE_HOME`), `--standalone`, a throwaway project whose only remote is a local bare folder, and the generated
bridge plugin at `<config>/plugins/teamrig/` with `opencode.json` naming `./plugins/teamrig`. The plugin carries the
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
