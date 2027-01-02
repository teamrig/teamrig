# Start here

New to teamrig? This page takes you from nothing to a working team: install the plugin, ask one tab for a team, and
learn the five words every other page uses. Each step links to the page with the details.

- [Install](#install)
- [Your first team](#your-first-team)
- [Five words to know](#five-words-to-know)
- [Where to go next](#where-to-go-next)

## Install

### Claude Code

Install teamrig, and teamrig-pane to keep your tasks beside the conversation:

```sh
claude plugin marketplace add teamrig/teamrig
claude plugin install teamrig@teamrig

claude plugin marketplace add teamrig/ui
claude plugin install teamrig-pane@teamrig-pane
```

Both repositories are public, so no GitHub account or key is needed: Claude Code clones over SSH when you have a key,
else over HTTPS. The plugin brings its own `teamrig` command, which every tab's Bash tool finds on its PATH; after the
first session start, terminals you open yourself find it too.

Open Claude Code in your project (in a tab already open, type `/reload-plugins` first), ask for a team, and tell your
lead what you want done. No config files to write. The first session start lists the secret deny lines your Claude
settings lack: type `teamrig install` in a terminal to see each change and add them on your yes.

- **Your tasks in view:** install [teamrig-pane](https://github.com/teamrig/ui) and run `/teamrig-pane`
  in a tab. It shows the session's tasks beside the conversation and makes no model calls, so it costs no tokens.
- **A command by hand:** type it after `/teamrig`, such as `/teamrig budget`. It runs on your machine and shows what
  it printed, also with no model call.
- **Every release first:** `teamrig channel preview --yes` moves your install to the preview channel, which takes
  each release as it is cut; `teamrig channel stable --yes` moves it back. You type either one yourself, in your
  terminal or after `/teamrig` in a tab: an agent's run is refused.
- **Updates:** see [Updating the plugin](../how-it-works.md#updating-the-plugin). Open tabs reload it by themselves
  once idle.

### An AI CLI with no teamrig plugin

Any other AI CLI, such as Codex CLI or Antigravity, installs teamrig from one file. Download
[install-teamrig.ts](https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts) and
run it with the hosts to connect:

```sh
cd ~
node Downloads/install-teamrig.ts --host codex-cli --yes
```

Run it from your home folder, not the downloads folder: on Windows it refuses a folder holding a git program. It
clones the release under `~/.teamrig/install/teamrig` (a later run clones afresh and keeps the old install beside it,
to delete once the new one works), copies it into the kit home through `teamrig kit install`, then runs that kit's
`teamrig install`, which checks git, Node.js and each AI CLI's version, writes each host's hooks file through
`teamrig setup hooks` (the hooks run from the kit home), gives each host teamrig's skills, the
guided team setup among them, through `teamrig setup skills`, gives each the task UI (docked where the AI CLI
installs plugins, else the standalone UI `teamrig ui` starts), makes teamrig its status line and syncs teamrig's
allow rules where it keeps them, leaves the tab title to teamrig where the AI CLI writes its own, on Windows sets up
the logon check that brings the sessions back after a reboot, asks whether the kit updates itself and, in a team's
project, for the keys of the team's repositories and the owner key (each saved by your system's own prompt), and puts `teamrig` on
your PATH itself
(`~/.teamrig/bin`, added to the Windows user Path or to `~/.profile` and your shell's start files, every entry kept),
and ends by listing, numbered in order, what is left for you by hand: signing in to each AI CLI and trusting its
hooks or project folders, reloading a session opened before the install, opening a new terminal to run `teamrig`,
and any one-time step your team's config waits on, after any problem its own checks found, each with its fix. Without `--yes` it
clones and writes nothing, only shows what it would do. It needs git and Node.js 22.18 or later.

### Requirements

Claude Code 2.1.139 or later and Node.js 22.18 or later. teamrig checks for anything else when you set up a team and
when a session starts, and tells you in plain words what is missing and how to fix it. Run
`teamrig automode install --yes` once on each machine, in auto mode too: it allows the commands that touch only the
team's files, and gives auto mode the team's facts, so neither a prompt nor auto mode's classifier stops them
([permissions](../../plugins/teamrig/skills/teamrig-guide/hooks.md#permissions)); `teamrig doctor`, `teamrig check`
and the session start say when that install is missing or was wiped, or when a rule in your AI CLI's settings blocks
a teamrig command. Windows and Linux: a fresh install, a
first team and every hook pass on both; tab circles and teamrig-pane: Windows only.

Not sure teamrig is running? Run `teamrig doctor` in a terminal: it checks every install step and prints the fix for
any that is missing.

## Your first team

1. Open Claude Code in your project folder. In a tab already open, type `/reload-plugins` first.
2. Ask for a team and say what for, in plain words, for example "Build a signup flow: an API, a web form and tests."
   If you ask for a team without saying what for, it asks you first.
3. The tab proposes a team in a few lines. Before anything changes, it backs up your Claude setup and shows what each
   session start costs and what to slim, and you answer yes or no to each group of findings.
4. On your yes, the tab becomes your lead: it writes the team, gives each session its first task and opens a tab for
   it. There are no config files to write.
5. Type `/teamrig-pane` in a tab to keep the tasks in view. It makes no model calls, so it costs no tokens.

From then on you tell the lead what you want, and it hands the work out. [Setting up a
team](grow-the-team.md#setting-up-a-team) shows each step, and [Set up a team by hand](../setup-by-hand.md) the two
small files it writes, if you'd rather write them yourself.

## Five words to know

- **lead**: the session you talk to. It hands out the work, takes whatever is late or stuck, settles the operational
  calls itself and brings you the rest in batches, and meets you once a day ([Run your day](run-your-day.md)).
- **session**: one Claude Code tab on the team, with a name such as `your-team-web`. It works its own task list,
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

## Where to go next

| You want to | Read |
| --- | --- |
| Know what your day with the team looks like | [Run your day](run-your-day.md) |
| Plan the work to your weekly token limit | [Plan the week](plan-the-week.md) |
| Add sessions, hire for a while, or split off a child team | [Grow the team](grow-the-team.md) |
| Keep pushes, packages and secrets safe | [Keep it safe](keep-it-safe.md) |
| Look up a feature, a command or a config key | [Features](../features.md), [commands](../commands.md), [configuration](../configuration.md) |
