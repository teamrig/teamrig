# Start here

New to teamrig? This page takes you from nothing to a working team: what teamrig is, how to install it on your AI
CLI, how to see that it is running, how to ask for a first team, and the five words every other page uses. Each step
says what to type and what you should see. Under each one, a closed **Steps for your AI CLI** box holds the same step
written for an AI CLI to follow, if you would rather ask yours for help; it says which lines only you can type.

- [What teamrig is](#what-teamrig-is)
- [Install](#install)
- [Check it is running](#check-it-is-running)
- [Your first team](#your-first-team)
- [Five words to know](#five-words-to-know)
- [Troubleshooting](#troubleshooting)
- [Where to go next](#where-to-go-next)

## What teamrig is

teamrig turns the AI CLI you already use into a team. You talk to one session, the lead. The lead splits your request
into tasks, opens a session (one tab of your AI CLI) for each part of the work and hands each session its tasks,
ranked. The sessions share one task list, wait on each other and on you through it, check their own risky steps and
ship through your repository's usual checks. You set the direction and answer the calls that are yours.

It runs on your machine from a plugin or one install file: no account, no server, nothing to sign up for. An AI CLI
without teamrig looks much the same at first glance, so after you install, [check it is running](#check-it-is-running).

## Install

Pick your AI CLI. Every route needs Node.js 22.18 or later and git; the [requirements](#requirements) say what else.

| AI CLI | Installs with | Section |
| --- | --- | --- |
| Claude Code | its plugin | [Claude Code](#claude-code) |
| Codex CLI | the install file | [Codex CLI](#codex-cli) |
| Antigravity CLI | the install file | [Antigravity CLI](#antigravity-cli) |
| OpenCode | not yet | [OpenCode](#opencode) |

### Claude Code

Install teamrig from a terminal (PowerShell on Windows, a terminal on macOS or Linux):

```sh
claude plugin marketplace add teamrig/teamrig
claude plugin install teamrig@teamrig
```

On Windows, add teamrig-pane to keep your tasks beside the conversation:

```sh
claude plugin marketplace add teamrig/ui
claude plugin install teamrig-pane@teamrig-pane
```

Both repositories are public, so no GitHub account or key is needed: Claude Code clones over SSH when you have a key,
else over HTTPS. The plugin brings its own `teamrig` command, which every tab's Bash tool finds on its PATH; after the
first session start, terminals you open yourself find it too.

Open Claude Code in your project (in a tab already open, type `/reload-plugins` first), then
[check it is running](#check-it-is-running). No config files to write. The first session start lists the secret deny
lines your Claude settings lack, for you to paste: teamrig never writes your permissions.

- **Your tasks in view:** install [teamrig-pane](https://github.com/teamrig/ui) and run `/teamrig-pane`
  in a tab. It shows the session's tasks beside the conversation and makes no model calls, so it costs no tokens.
- **A command by hand:** type it after `/teamrig`, such as `/teamrig budget`. It runs on your machine and shows what
  it printed, also with no model call.
- **Every release first:** `teamrig channel preview --yes` moves your install to the preview channel, which takes
  each release as it is cut; `teamrig channel stable --yes` moves it back. You type either one yourself, in your
  terminal or after `/teamrig` in a tab: an agent's run is refused.
- **Updates:** see [Updating the plugin](../how-it-works.md#updating-the-plugin). Open tabs reload it by themselves
  once idle.

<details><summary>Steps for your AI CLI</summary>

1. Run `claude --version`. It must print 2.1.139 or later; if not, tell the person to update Claude Code and stop.
2. Run `node --version`. It must print v22.18.0 or later; if not, tell the person to install Node.js 22.18 or later
   and stop.
3. Run `claude plugin marketplace add teamrig/teamrig`, then `claude plugin install teamrig@teamrig`. Each must exit
   0; if one does not, show the person its output and stop.
4. On Windows only, run `claude plugin marketplace add teamrig/ui`, then
   `claude plugin install teamrig-pane@teamrig-pane`.
5. Tell the person to open Claude Code in their project, or to type `/reload-plugins` in a tab already open, then
   follow [Check it is running](#check-it-is-running).

</details>

### Codex CLI

Codex CLI installs teamrig from one file,
[install-teamrig.ts](https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts), on the
release branch. Download it into your Downloads folder and run it from your home folder: on Windows the install
refuses to run from a folder that holds a git program, which a downloads folder can.

On Windows, in PowerShell:

```powershell
cd ~
Invoke-WebRequest -UseBasicParsing -OutFile Downloads/install-teamrig.ts https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts
node Downloads/install-teamrig.ts --host codex-cli --yes
```

On macOS or Linux:

```sh
cd ~
curl -fsSL --create-dirs -o Downloads/install-teamrig.ts https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts
node Downloads/install-teamrig.ts --host codex-cli --yes
```

The install prints one `STEP` line per step, then a numbered `BY HAND` list of what is left for you, such as signing
in to Codex CLI and trusting teamrig's hooks in its `/hooks`. Its last line tells you how it went:

- `PASS teamrig <version> is installed: take the BY HAND steps above, then start a new session of your AI CLI`: take
  those steps, open a new terminal so it finds `teamrig`, then [check it is running](#check-it-is-running).
- A line that starts with `FAILED`: teamrig is not set up, and a Codex CLI you start now runs without it. Fix the
  `FAILED` line under the step it names, then run the same `node` line again.

Without `--yes` the install changes nothing and only shows what it would do. [What the install file
does](#what-the-install-file-does) lists each step.

<details><summary>Steps for your AI CLI</summary>

1. Run `node --version` and `git --version`. Node.js must be v22.18.0 or later and git must run; if not, tell the
   person what is missing and stop.
2. From the home folder, download
   `https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts` to
   `Downloads/install-teamrig.ts` with the Windows or the macOS and Linux line above.
3. Never run the install with `--yes` yourself: it changes the person's setup, and teamrig refuses it from an agent.
   Tell the person to open their own terminal, type `cd ~`, then
   `node Downloads/install-teamrig.ts --host codex-cli --yes`, and to paste you what it prints.
4. Read its last line. `PASS teamrig ...`: show the person each numbered `BY HAND` step and wait until they say each
   is done. `FAILED ...`: show the person the `FAILED` lines with their fixes, apply a fix only on their yes, then ask
   them to type the install line again.
5. Ask the person to open a new terminal and follow [Check it is running](#check-it-is-running).

</details>

### Antigravity CLI

Antigravity CLI installs teamrig from the same file as [Codex CLI](#codex-cli), with `--host antigravity-cli`. Run it
from your home folder.

On Windows, in PowerShell:

```powershell
cd ~
Invoke-WebRequest -UseBasicParsing -OutFile Downloads/install-teamrig.ts https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts
node Downloads/install-teamrig.ts --host antigravity-cli --yes
```

On macOS or Linux:

```sh
cd ~
curl -fsSL --create-dirs -o Downloads/install-teamrig.ts https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts
node Downloads/install-teamrig.ts --host antigravity-cli --yes
```

Its output and last line read as on [Codex CLI](#codex-cli): on `PASS`, take the `BY HAND` steps, open a new terminal
and [check it is running](#check-it-is-running); on `FAILED`, fix the line it names and run it again.

<details><summary>Steps for your AI CLI</summary>

Follow the steps for [Codex CLI](#codex-cli), with `--host antigravity-cli` in place of `--host codex-cli` in step 3.

</details>

### OpenCode

Not installable yet. teamrig's OpenCode support is being built, and the install file does not set it up for you yet.
To be told when it does, [open an issue](https://github.com/teamrig/teamrig/issues/new) or follow the repository.

### What the install file does

The install file clones the release under `~/.teamrig/install/teamrig` (a later run clones afresh and keeps the old
install beside it, to delete once the new one works), copies it into the kit home through `teamrig kit install`,
then runs that kit's `teamrig install`, which checks git, Node.js and each AI CLI's version, writes each host's hooks
file through `teamrig setup hooks` (the hooks run from the kit home), gives each host teamrig's skills, the guided
team setup among them, through `teamrig setup skills`, gives each the task UI (docked where the AI CLI installs
plugins, else the standalone UI `teamrig ui` starts), makes teamrig its status line and syncs teamrig's allow rules
where it keeps them, leaves the tab title to teamrig where the AI CLI writes its own, on Windows sets up the logon
check that brings the sessions back after a reboot, asks whether the kit updates itself and, in a team's project, for
the keys of the team's repositories and the owner key (each saved by your system's own prompt), and puts `teamrig` on
your PATH itself (`~/.teamrig/bin`, added to the Windows user Path or to `~/.profile` and your shell's start files,
every entry kept). It then checks its own work: the kit home runs the new version, your PATH holds its folder and
each AI CLI has teamrig, and any part that is missing fails the run. It ends by listing, numbered in order, what is
left for you by hand: signing in to each AI CLI and trusting its hooks or project folders, reloading a session opened
before the install, opening a new terminal to run `teamrig`, and any one-time step your team's config waits on, after
any problem its own checks found, each with its fix.

### Requirements

Claude Code 2.1.139 or later and Node.js 22.18 or later. teamrig checks for anything else when you set up a team and
when a session starts, and tells you in plain words what is missing and how to fix it. Run
`teamrig automode install --yes` once on each machine, in auto mode too: it allows the commands that touch only the
team's files, and gives auto mode the team's facts, so neither a prompt nor auto mode's classifier stops them
([permissions](../../plugins/teamrig/skills/teamrig-guide/hooks.md#permissions)); `teamrig doctor`, `teamrig check`
and the session start say when that install is missing or was wiped, or when a rule in your AI CLI's settings blocks
a teamrig command. Windows and Linux: a fresh install, a
first team and every hook pass on both; tab circles and teamrig-pane: Windows only. macOS runs every test in CI,
with no fresh install proven on it yet.

## Check it is running

An AI CLI without teamrig looks much like one with it, so check once after you install. Open a new terminal (on
Claude Code you can also type `/teamrig doctor` in a tab) and run:

```sh
teamrig doctor
```

Its first line says where you stand:

- `STATUS teamrig <version> active · <AI CLI> · no team yet: ask "Set up a team to ..." · all checks pass`: teamrig is
  installed and running. Go on to [Your first team](#your-first-team).
- `STATUS teamrig <version> active · <AI CLI> · team <team> · you are <session> · all checks pass`: you are in a
  team's project, in that session's tab.
- `STATUS ... · 1 problem(s): <what>; fix: <how>`: teamrig runs, but a part of it is missing. Each `PROBLEM` line
  below names one with its fix; run `teamrig doctor` again once you have fixed them.
- `teamrig: command not found`, or on Windows `The term 'teamrig' is not recognized`, or no `STATUS` line at all:
  teamrig is not installed, or this terminal was opened before the install. Open a new terminal and try again; if it
  still fails, install again for your AI CLI from [Install](#install) and read the install's last line.

Until the first line reads `STATUS teamrig ... active`, the AI CLI you open is a plain one, not teamrig: asking it for
a team does nothing.

<details><summary>Steps for your AI CLI</summary>

1. Run `teamrig doctor` in a new shell.
2. If the command is not found, or the first line does not start with `STATUS teamrig `, tell the person teamrig is
   not installed or not on this shell's PATH, and send them back to the install section for their AI CLI.
3. If the first line ends with `all checks pass`, tell the person teamrig is running and go on to Your first team.
4. Otherwise, show the person each `PROBLEM` line with its fix, apply a fix only on their yes, and run
   `teamrig doctor` again.

</details>

## Your first team

1. Open your AI CLI in your project folder. On Claude Code, in a tab already open, type `/reload-plugins` first.
2. Ask for a team and say what for, in plain words, for example "Set up a team to build a signup flow: an API, a web
   form and tests." If you ask for a team without saying what for, it asks you first.
3. The tab proposes a team in a few lines. Before anything changes, it backs up your AI CLI's setup and shows what each
   session start costs and what to slim, and you answer yes or no to each group of findings.
4. On your yes, the tab becomes your lead: it writes the team, gives each session its first task and opens a tab for
   it. There are no config files to write.
5. On Claude Code, type `/teamrig-pane` in a tab to keep the tasks in view. It makes no model calls, so it costs no
   tokens.

From then on you tell the lead what you want, and it hands the work out. [Setting up a
team](grow-the-team.md#setting-up-a-team) shows each step, and [Set up a team by hand](../setup-by-hand.md) the two
small files it writes, if you'd rather write them yourself.

<details><summary>Steps for your AI CLI</summary>

1. Check that `teamrig doctor` prints a first line that starts with `STATUS teamrig `; if not, follow
   [Check it is running](#check-it-is-running) first.
2. Ask the person what the team is for, if they have not said.
3. Follow teamrig's guided team setup skill: propose the team, and change nothing before the person says yes.

</details>

## Five words to know

- **lead**: the session you talk to. It hands out the work, takes whatever is late or stuck, settles the operational
  calls itself and brings you the rest in batches, and meets you once a day ([Run your day](run-your-day.md)).
- **session**: one AI CLI tab on the team, with a name such as `your-team-web`. It works its own task list,
  the most valuable work first, and an idle one wakes by itself when urgent work is handed to it
  ([Who is on the team](grow-the-team.md#who-is-on-the-team)).
- **task**: one line on the team's task list, saying what and why in plain words, with one owner, a priority and a
  due date. Only its owner moves it from one status to the next ([A task's life](../how-it-works.md#a-tasks-life)).
- **waiting**: a started task that cannot go on, with each reason it waits for: a decision or an approval, another
  task, or a time. It stays waiting until every reason has cleared, and its session goes on with its other tasks
  meanwhile. A wait on you reaches you through the lead, in a batch.
- **verifying**: a change that has shipped and waits for what proves it, such as a test run, a night's flow or a
  number. It stays in view until its owner records that proof and sets it done, so a shipped change is proven, not
  assumed.

## Troubleshooting

| What you see | What it means | What to do |
| --- | --- | --- |
| The install's last line is `FAILED the install stopped at the <step> step` | A step went wrong, so the install stopped there and teamrig is not set up | Fix the `FAILED` line under `STEP <step>`: it names its fix. Then run the install again |
| A `FAILED` line under `STEP self-check` | The install wrote its steps, but reading them back found a part missing: your PATH, or teamrig in one of your AI CLIs | Each line names the part and its fix, usually to run the install again; then open a new terminal |
| `teamrig: command not found`, or on Windows `The term 'teamrig' is not recognized` | This terminal does not find teamrig: it was opened before the install, or the install did not finish | Open a new terminal and [check it is running](#check-it-is-running) again |
| A Claude Code tab opened before the install has no teamrig | Claude Code loads plugins when a session starts | Type `/reload-plugins` in it, or open a new tab |
| You ask for a team and get a plain answer | The AI CLI you are in runs without teamrig | [Check it is running](#check-it-is-running) and fix what its first line names |
| teamrig's own commands stop at a permission prompt, and `teamrig doctor` names `AUTOMODE-MISSING` | The allow rules for teamrig's commands are not in your AI CLI's settings on this machine | Run `teamrig automode install --yes` once, in your own terminal |

<details><summary>Steps for your AI CLI</summary>

1. Match what the person sees to a row above and tell them its meaning and what to do.
2. Never run the install file with `--yes` or `teamrig automode install --yes` yourself: both change the person's setup,
   and teamrig refuses them from an agent. Tell the person the line to type.
3. If no row matches, run `teamrig doctor` and show the person each `PROBLEM` line with its fix.

</details>

## Where to go next

| You want to | Read |
| --- | --- |
| Know what your day with the team looks like | [Run your day](run-your-day.md) |
| Plan the work to your weekly token limit | [Plan the week](plan-the-week.md) |
| Add sessions, hire for a while, or split off a child team | [Grow the team](grow-the-team.md) |
| Keep pushes, packages and secrets safe | [Keep it safe](keep-it-safe.md) |
| Look up a feature, a command or a config key | [Features](../features.md), [commands](../commands.md), [configuration](../configuration.md) |
