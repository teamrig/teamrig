# A core that names no AI CLI (design)

> **Status: in progress.** A design record, not how teamrig works today. The check is built; the slices below move the
> host words out of the core one group at a time.

**Contents**

- [The rule](#the-rule)
- [Holding it: the host-word check](#holding-it-the-host-word-check)
- [The groups](#the-groups)
- [Order of work](#order-of-work)

## The rule

The core says what it needs from the AI CLI it runs in, and a host port answers. Only the adapter of a host
(`src/adapters/hosts/<id>`) names that host's files, programs, environment variables, tool names and payload words. A
fix or a feature is built once behind the port, so every AI CLI gets it, and a host that cannot do it yet says so in
its declaration.

A comment that states a fact about a host is fine. Code and the text a user reads are not: a Codex CLI user who reads
"resumed in your last Claude Code session" was told something false.

## Holding it: the host-word check

`node tools/ci/host-words-cli.ts` reads every source file of `src` outside `src/adapters/hosts` and `src/testing`,
specs aside. It blanks the comments and counts each host's product word (the first word of the name its declaration
gives, in lower case: `claude`, `codex`, `antigravity`) anywhere in the rest, so `CLAUDE_PROJECT_DIR`, `'.claude'`,
`claudeDir` and `claude-code` all count. A new host's word counts from the day its declaration ships.

- `tools/ci/host-words.json` lists each file that names a host today and how often. A count may fall, never rise, and a
  file the list lacks may name none. `--list` prints each hit, `--write` records a fall and refuses a rise or a new file.
- On a pull request CI passes `--base <commit>`, which holds each count to the lower of the list and the base branch's
  copy, as the boundaries and provider-word checks do.
- The list was seeded once, from the audit of 2026-12-01: 121 files, 473 words. Each slice below lowers it. At the end
  only the hosts list (`src/composition/adapters.ts`, the `hosts` enum of the config schema) stays.

Claude Code's tool names (`Bash`, `Agent`, `subagent_type`) and payload words (`compact`, `authentication_failed`) carry
no product word, so this check misses them. Groups F and G remove them, and their slices add the words they remove.

## The groups

Each group moves behind a port method, most of them on a port that exists.

| Group | What names the host | Target port |
| --- | --- | --- |
| A | Instruction and settings files (`CLAUDE.md`, `.claude/rules`, `CLAUDE_PROJECT_DIR`) in rules, setup and config defaults | `HostPaths`: instruction files, settings files, skill and agent folders |
| B | Skill folder detection (a `.claude/skills` pattern) and the auto-mode denial text | `HostPaths`, `HostSteps` |
| C | The plugin update runs `claude plugin update`; the kit source kind `claude-code-plugin` | `HostPlugin`: an update step; a `host-plugin` source kind |
| D | Requirements: a minimum Claude Code version, no check on other hosts | `SessionLauncher`: the minimum and the running version |
| E | Session id and environment names in the core; `src/mod`, Claude Code's in-tab mod | `src/mod` moves into the claude-code adapter; `SessionIdentity`, `SessionVariables` |
| F | Tool names matched in the core (`'Bash'`, `'Agent'`, `PreToolUse`) | `ToolCallShape` kinds; allow rules to `HostPermissions` |
| G | Payload values read raw (start source `compact`, `stop_hook_active`, error kinds, `rate_limits`) | `HookBridge`, `UsageMeter` |
| H | Prompt history cleaning reads Claude Code's history files | `HostSecrets`, or unsupported |
| I | The shell snapshot's environment names | `SessionVariables` |
| J | The skill doctor runs Claude Code's CLI | `HostPluginSkills`, or unsupported |
| K | The push guard reviews only Claude Code's config files | every adapter's config file set |
| L | The transcript layout (project folder per session, session id pattern, the folder a session resumes in) in budget, sessions and restore | `TranscriptFiles` (moved) |

User text that names Claude Code where the host may be another CLI takes the host's name from the launcher port, or
neutral words ("AI CLI session").

## Order of work

Each slice ships alone and lowers the list. The order goes by the bugs each slice closes on Claude Code, Codex CLI and
Antigravity, not by the table.

0. The check, refusing a new file from the start (this change).
1. User text from the port.
2. Groups A and B, with the adapter proof slices that touch the same paths.
3. F, then G, C, D, K, then H, I and J.
4. E, `src/mod` into the claude-code adapter as its own mechanical change.
5. The stored field names (`claude`, `claudeDir`, `claudePid`), with a legacy reader for each file that holds them.

Group L went first, out of this order: Codex CLI keeps its transcripts in a date tree, so opening and resuming Codex
sessions needed the core to find transcripts through a port before any other group.
