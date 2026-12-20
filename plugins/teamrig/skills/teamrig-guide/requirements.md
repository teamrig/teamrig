# Requirements

What teamrig needs on the machine, from its code and its CI.

| Needs | Version or setting | Why |
| --- | --- | --- |
| Claude Code | 2.1.139 or later | It loads the plugin, runs its hooks and puts `teamrig` on the PATH. Every hook uses the exec form (`args`), which Claude Code added in 2.1.139. CI does not run Claude Code; hand tests ran on 2.1.299 and 2.1.300. The automatic refresh's `/clear` comes from the plugin's mod (Claude Code's function hooks, tried on 2.1.299); a Claude Code that does not load it gets the restart instead. |
| Node.js | 22.18 or later (`engines` in `package.json`) | `teamrig` and every hook run `node <plugin>/dist/cli/main.js`, so `node` must be on the PATH. 22.18 is the floor `package.json` sets; no older Node.js is tested. |
| Operating system | Linux, Windows or macOS | CI runs the tests on ubuntu, windows and macos, each on Node 22; a newer Node.js is not tested. |
| git | 2.36 or later | The push guard reads git config and aliases; `teamrig commits check` runs git. The secret scan reads what a merge's resolution added with `git log --diff-merges=remerge` (2.36), and every checkout read runs `git rev-parse --path-format` (2.31). Not needed for tasks or inboxes. |
| A terminal for `teamrig open` | see below | Only `open` uses one; every other command works in any shell. |

## The requirements check

teamrig checks git, the AI CLI it runs in and Node.js itself, and says what is missing in one plain line with the fix
([errors](errors.md#requirements)):

- when a session of a team starts, shown to the user once per AI CLI session;
- when `teamrig team create` sets up a team, as `WARN` lines before anything else;
- in `teamrig doctor`, as `requirement` findings.

The AI CLI's oldest version, how its running version is read and the command that updates it come from its adapter
(the host steps' `version`); an AI CLI whose adapter declares none is not checked. Claude Code's is 2.1.139, read from
`$AI_AGENT` (set since version 2.1.120). The check also reads the running Node.js and the PATH for git; the only
program it starts is `git version`, when git is on the PATH. Below Claude Code 2.1.139 the hooks cannot run, so only
`team create` and `doctor` can say so; below 2.1.120 the version is unknown and nothing is said. Each line ends by
restarting the AI CLI the run is in, which reads the new PATH, or `open a new terminal` when no adapter names it.
Outside a team's projects the hooks say nothing.

No Claude Code setting has to be turned on for teamrig in auto mode. In default mode, the allow rules
`teamrig automode install` adds save a question before each command that touches only the team's files:
[hooks.md](hooks.md#permissions). The GitHub CLI (`gh`) is needed only for `teamrig issue sync`, which reads GitHub
issues: [GitHub sync](https://github.com/teamrig/teamrig/blob/main/docs/github-sync.md).

## Node.js from a version manager, and Node.js upgrades

teamrig runs whatever `node` the PATH gives a process that no shell started: the AI CLI's hooks and queued steps run
with no login shell. Any way of installing Node.js works when it puts `node` there:

- the official installer, a package manager, or a folder of your own on the PATH;
- a version manager whose `node` is a fixed PATH entry: a link to the active version (nvm-windows) or a shim
  (Volta, mise's shims folder). A shim starts one more program on every `node` launch, and hooks launch `node` on
  every tool call;
- not a manager's per-shell activation alone (`fnm env`, `mise activate`, nvm's `nvm.sh`): it sets the PATH of your
  interactive shell only, so hooks started outside it find no `node` or an older one. Add the manager's fixed folder
  to the PATH as well.

On Windows, the Node.js installer over `C:\Program Files\nodejs` closes, or asks you to close, every `node` started
from that folder before it replaces the files: each session's hooks and each queued step stop. Upgrade when no session
is working, or install the new version into a new folder beside the old one and point the PATH entry (or its link) at
it: running sessions finish on the old version, new ones start on the new one, and a session moves over when its AI
CLI restarts. On macOS and Linux a running `node` keeps the program it started with, and each later launch takes the
new version.

## Install and update

```sh
claude plugin marketplace add teamrig/teamrig
claude plugin install teamrig@teamrig
```

While the plugin is enabled, its `bin/` folder is on the PATH of Claude Code's Bash and PowerShell tools:
`bin/teamrig` serves bash, `bin/teamrig.cmd` PowerShell and cmd. An argument that holds a line break, such as a
multi-line `--description`, reaches teamrig whole from all three, although cmd.exe alone would cut it at the break
([the refusal when it cannot](errors.md#usage-errors-exit-64)). For your own terminals, outside Claude Code, the first
session start after an install or update writes `teamrig.mjs`, `teamrig` and on Windows `teamrig.cmd` to `~/.teamrig/bin`,
which run the kit home's current version (the one `teamrig kit versions` marks `current`) once its files match the
list it was installed with, and refuse with `teamrig files changed: <paths>` (or `no teamrig installed`, `install
record changed`, `teamrig files moved`) when they do not, naming the kept versions you can move to: a hook it runs is
then blocked, except the ones that only add context. `teamrig kit use <version> --yes`, naming a kept version, sets it
right, from any terminal: on a broken current that one call runs from the version it names, once that version's own
files match its list. The start also adds that folder at the end of your user PATH, so a program you put
there first keeps its place: on Windows the `Path` value of
`HKCU\Environment`, elsewhere a marked block in `~/.profile`, and in `~/.bash_profile`, `~/.bashrc` and `~/.zshrc`
where they exist (`~/.zshrc` always on macOS). A terminal opened before that keeps its old PATH: open a new one. The
start that adds the folder says so once, to you and the model; the step is logged in `~/.teamrig/restore/restore.log`. A team that sets [cliOnPath.enabled] false writes neither, so an
entry you removed stays removed; `teamrig doctor` names the folder when it is not on your PATH (`cli-path`). Only a start in the
default teamrig home, `.teamrig` in your home folder, touches your PATH: with `$TEAMRIG_HOME` set to another folder, as
for a trial, a start writes the launchers in that home's `bin` and leaves the PATH as it is; run them by their full
path, or add the folder yourself. Each change to the plugin raises its version; to take the newest one, follow
[Updating the plugin](https://github.com/teamrig/teamrig/blob/main/docs/how-it-works.md#updating-the-plugin).

## Terminals for `teamrig open`

`--terminal auto` (the default, [open.terminal]) tries tmux when run inside tmux, then the platform's own:

| Platform | Terminal | Program it runs |
| --- | --- | --- |
| any, inside tmux | `tmux` | `tmux new-window` (tmux 3.0 or later) |
| Windows | `windows-terminal` | `wt.exe` |
| macOS | `macos-terminal` | Terminal, through `osascript` |
| macOS, opt-in | `iterm2` | iTerm2, through `osascript`: a tab of its current window, a new window when none is open |
| Linux | `gnome-terminal`, then `konsole`, then `x-terminal-emulator` | the first one found |

When none works, or with `--terminal print`, `open` prints the command to run in a new terminal and exits 3.
`--terminal headless`, an opt-in `auto` never picks, runs the session with no window: on Windows under the
`conhost.exe --headless` Windows ships, started by `cmd start`; elsewhere in a detached tmux session (tmux 3.0 or
later), `teamrig-<title>`.
`--terminal iterm2` (or `open.terminal: iterm2`), also an opt-in `auto` never picks, opens each session as a new tab
of iTerm2's current window instead of a Terminal window. macOS asks once to let the program that runs it control iTerm2.
With [open.teamWindow] on, each tab of the team's sessions (`open`, a meeting start, a refresh restart, the idle
pass's reopen, a restore after a reboot) opens in a Windows Terminal window of the team's own, `teamrig-<team>`, made
when none is open, so each team's tabs stay apart; the other terminals open as before.
[open.tabProfile] names the terminal's own profile those tabs open in, per terminal, such as
`{ "windows-terminal": "Windows PowerShell" }`: Windows Terminal, Konsole and GNOME Terminal open it, the other
terminals name no profiles; a terminal left out opens its default profile.
[open.tabShell] keeps a tab open in a shell once its AI CLI ends, per terminal, such as
`{ "windows-terminal": "powershell" }`: `powershell` and `pwsh` run it under `-NoExit`, `bash`, `zsh` and `sh` run
it, then an interactive shell; a terminal left out runs the AI CLI alone, so its tab ends with it.
The new tab runs `claude`, so Claude Code must be on that terminal's PATH.

## The status line (optional)

`teamrig budget` reads each session's use from the transcripts with no setup. The week's use in percent and its
reset come from Claude Code's status line, which a plugin cannot set. Set it once with this command, in a terminal
or typed as `! teamrig statusline install` in Claude Code. It shows the change; run it again with `--yes` to write
it:

```sh
teamrig statusline install
```

It writes a small launcher to `<kit home>/bin`, which each time it runs loads the kit launcher in its own process,
which checks the current version before it runs it, else starts the installed plugin's CLI, so an update needs no new setup, and makes it the status line in your user `settings.json` (`~/.claude/settings.json`,
or in `$CLAUDE_CONFIG_DIR`). A status line you already have keeps running: the launcher goes in front of it in a
pipe and hands it the same input ([commands.md](commands.md#teamrig-statusline-install)). The launcher saves a
small snapshot per Claude Code session in the team's `budget.statusSnapshotDir`, keeps the week's reading in that
folder's `.week` file for the hooks to read and, on a plan with a five-hour window, that window's in `.five-hour`,
and prints the model and the plan's use. `teamrig statusline
uninstall` takes it back out. You can instead have your own status line write the same snapshot JSON
([commands.md](commands.md#teamrig-statusline)) and point `budget.statusSnapshotDir` at its folder; delete a
`.week` and `.five-hour` left there by `teamrig statusline`, else teamrig keeps reading its old week. Without either, set `budget.weeklyLimitW` and `budget.reset` for daily budgets in percent, or
`teamrig budget` shows W only.

## The task pane (optional)

The teamrig-pane plugin shows a session's tasks beside the conversation. It has its own requirements:
[teamrig-ui guide](https://github.com/teamrig/ui/blob/main/plugins/teamrig-ui/skills/teamrig-ui-guide/SKILL.md).
