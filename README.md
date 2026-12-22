<h1 align="center"><img src="docs/images/brand/logo.svg" alt="teamrig" height="56"></h1>

<p align="center"><b>Prompts make an agent. A rig makes a team.</b></p>

<p align="center">teamrig supercharges the AI coding tools you already use and turns them into one living, breathing
team, as big as the job needs.</p>

![A lead session takes a request, hires members, hands out tasks and brings the user one decision.](docs/images/hero.svg)

One agent is a tool. Ten agents in ten tabs is chaos. **teamrig makes them a team**: a lead that plans and
delegates, teams that own their work end to end, and as many sub-teams as the job needs, all moving as one.

You set the direction. The team plans the week, ranks what matters, reviews its own risky steps, ships, and
comes back to you only for the calls that are yours.

**Built for swarms.** There is no fixed limit: run as many agents as your machine can hold. Early users already run 30 to 90+ agents at once as one cohesive team: every team and sub-team led, every task owned, no agent conflicts.

## Quick start

Three steps: install teamrig on your AI CLI, check that it is running, and ask for a team.
[Start here](docs/guides/start-here.md) has each step for every AI CLI and system, with what you should see.

**1. Install.** On Claude Code, from a terminal:

```sh
claude plugin marketplace add teamrig/teamrig
claude plugin install teamrig@teamrig
```

On Windows, add teamrig-pane to keep your tasks beside the conversation:

```sh
claude plugin marketplace add teamrig/ui
claude plugin install teamrig-pane@teamrig-pane
```

On Codex CLI or Antigravity CLI, download
[install-teamrig.ts](https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts) into
your Downloads folder and run it from your home folder (`--host antigravity-cli` for Antigravity):

```sh
cd ~
node Downloads/install-teamrig.ts --host codex-cli --yes
```

It gives your AI CLI teamrig's hooks and skills, the guided team setup among them, then lists what is left for you
by hand, such as trusting teamrig's hooks in your AI CLI's `/hooks`. Its last line starts with `PASS` when teamrig is
installed; one that starts with `FAILED` means it is not, and says what to fix.
[What the install file does](docs/guides/start-here.md#what-the-install-file-does) lists each step it takes. OpenCode
is not installable yet.

**2. Check it is running.** Open a new terminal and run `teamrig doctor`. Its first line starts with
`STATUS teamrig <version> active` when teamrig is running. `command not found`, or no `STATUS` line, means your AI
CLI is a plain one, not teamrig: [Check it is running](docs/guides/start-here.md#check-it-is-running) says what to do.

**3. Ask for a team.** Open your AI CLI in your project (on Claude Code, in a tab already open, type
`/reload-plugins` first) and ask:

```text
Set up a team to <what you want done>.
```

Approve the team it proposes and that session becomes your lead. From there you set the direction; the team does
the rest.

Once on each machine, auto mode too, let the team's own commands run without a prompt:

```sh
teamrig automode install --yes
```

It adds teamrig's allow rules, and the team's auto mode lines where your AI CLI has them, to your own settings,
keeping a backup; without `--yes` it only shows the change. `teamrig doctor` and each session start say when they
are missing, gone after something rewrote your settings, or blocked by a rule of yours. On Claude Code, the first
session start lists the secret deny lines your settings lack, for you to paste: teamrig never writes your
permissions.

**Requirements:** Node.js 22.18+ and Claude Code, Codex CLI or Antigravity CLI
([request another](https://github.com/teamrig/teamrig/issues/new)).
[Documentation](docs/guides/start-here.md) · [Features](docs/features.md) · Free and open source, runs on your
machine, no account.

<!-- Until `npx teamrig install` ships (T6211), the install block holds the Claude Code lines a clean profile proved
on the stable release, and links the guide for the other AI CLIs. -->

## From an early user

> "It simply changed my life for the better."
>
> "It's crazy how much I get done in a week. Something like a month."
>
> "It won't let me take side quests to skip the boring parts. It makes me do it properly, and that's the beauty."
>
> "Around 60 to 70 agents, three days straight. I'm limited only by memory and CPU."
>
> \- Eyal, an early teamrig user

## You manage. The team does the work.

Stop micromanaging agents. The leads handle the day-to-day work and come to you only for the decisions that matter.

![One window, a tab per session; the lead brings two decisions, each with its pick.](docs/images/terminal-view.svg)

<details>
<summary>How it changes your day</summary>

Without teamrig, you are the glue: you steer every tab, relay every message and decide every small thing, and the
noise takes your whole day. With teamrig you become the manager. The leads plan, assign, follow up and settle the
operational calls themselves. You oversee, set direction and make the business calls: what to build, what it may
cost, what is safe to change.

</details>

## Meetings, not interruptions

Hold a daily meeting with your lead, or let a lead call one when an important decision needs you.

![A meeting in the lead's tab: what got done, what is late, and the decisions that need you.](docs/images/lead-meeting.svg)

<details>
<summary>How meetings work</summary>

Questions that can wait are held for the meeting instead of pinging you all day. Each decision arrives with its
options and the lead's recommendation, so you answer in minutes. Urgent matters still reach you at once, and you can
meet any lead or agent whenever you want.

</details>

## Teams that scale themselves

Leads add agents as the work grows and split into sub-teams when one team is not enough.

![How a team grows, from a lead and a few members to teams of teams.](docs/images/growth.svg)

<details>
<summary>How teams grow</summary>

Each agent is a session of your AI CLI in its own terminal tab, owning one area. A lead brings in agents when new
work starts and lets them go when it ends, so the team stays the size the work needs. Large efforts become teams of
teams, each with its own lead, and you still talk to one lead at the top.

</details>

## Plans and priorities, built in

Every team works from one ranked plan that fits your usage limit and reshuffles itself when new work lands.

![The week planned from the usage left, most important work first, with a reserve for incidents.](docs/images/plan.svg)

<details>
<summary>How planning works</summary>

teamrig plans the week from your AI subscription's usage, ranks work by what a delay costs, and keeps a reserve for incidents. When a new task, bug or issue arrives, the lead ranks it and reorganizes the board and priorities around it. A blocker jumps to the front: its owner drops everything and fixes it. And when a job must ship by a set time, you call a rush: the team goes all in on it, past the usual budget, until it is done. A pace line shows whether the team is ahead or behind, and work that does not fit moves to the next week instead of stopping halfway.

</details>

## Work that gets finished

Every task has one owner who sees it through: built, tested, merged and proven.

![One task's trip, from the lead to merged and proven.](docs/images/task-flow.svg)

<details>
<summary>How work gets done</summary>

All teams share one task list with an owner, priority, due date and proof for each task, so nothing is done twice
and nothing falls through. Changes go through reviewed, queued merges, and a task counts as done only once its proof
exists. GitHub issues can feed the same list.

</details>

## Agents that truly work together

Agents hand off work and share one memory: every decision kept with why it was made, what caused it, what it touched and what came of it. No more blind spots, no more "no idea why that happened."

![Agents hand off work through one shared memory, and one decision traced back to its cause and result.](docs/images/teamwork.svg)

<details>
<summary>How agents collaborate</summary>

Every task carries its full story: who asked for it and why, what it waits on and what it unblocks, each decision with its reason, the evidence it was done, and the follow-ups it left. You or any agent can trace any change back to where it started. Every agent works from the same task list and talks through a shared inbox: it asks the owner of an area instead of
guessing, waits on another agent's task instead of polling, and wakes a peer only when there is work it must act on
now. When an agent's context fills up, it writes a handover of what it knows, so the next session continues with the
same memory instead of starting cold.

</details>

## Fewer tokens, more done

Proper management and scheduling cut the waste, so your usage goes into work, not noise.

![The same subscription spent by agents alone, with work done twice, idle loops and noise, and with teamrig, almost all work.](docs/images/savings.svg)

<details>
<summary>Where the savings come from</summary>

No task is done twice, idle agents stop instead of looping, and agents are woken only for work they act on. Messages
are short and batched, handovers replace re-reading long histories, and each agent's share of the week is tracked
against the plan, so the team ships more from the same subscription.

</details>

## Safe by default

Guards stop force-pushes, leaked secrets and unvetted packages, and risky steps get a security review first.

![Four guards: a force-push, a secret in a commit and an unvetted package are stopped; a risky command is approved after review.](docs/images/guards.svg)

<details>
<summary>What the guards cover</summary>

Pushes to your main branch ask for approval. Commands that need extra rights go through a security reviewer role
before they run, and steps you must run by hand come as a reviewed file, never as code pasted in chat. teamrig never
writes your AI CLI's permissions: it lists the deny lines your settings lack for you to add.

</details>

## Gets better every day

What the team learns, it keeps: procedures become skills, lessons become team rules.

![A procedure worked out once becomes a skill the team reuses.](docs/images/skill.svg)

<details>
<summary>How the team learns</summary>

When an agent works out a procedure it will need again, it writes the steps and the traps down as a skill any agent
can reuse. A lesson that applies everywhere becomes a team rule. The team gets faster at its own work over time.

</details>

## Never loses its place

Full contexts, crashes and reboots don't stop the team; every agent picks up where it left off.

![After a reboot, every session reopens where it left off.](docs/images/reboot.svg)

<details>
<summary>How work survives</summary>

Tasks, notes and messages live on disk, not in any agent's memory. When an agent's context fills up, it hands over
to a fresh session that continues the work. After a reboot, teamrig reopens each session where it stopped.

</details>

<details>
<summary>About teamrig: multi-agent coding, agent orchestration, token budgets</summary>

teamrig is an open-source harness that turns many AI coding agents into one team in your terminal: a lead session
that plans and delegates, a shared ranked task list, a weekly token budget, a security reviewer role and guards,
queued merges, teams of teams, and crash recovery. It works with any AI CLI through adapters.

</details>

## Licence

[Apache 2.0](LICENSE) · [NOTICE](NOTICE) · [Name policy](TRADEMARKS.md) · [Contributing](CONTRIBUTING.md)
