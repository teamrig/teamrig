---
name: dev-github-intake
description: Take in a teamrig issue or pull request as a maintainer, by the plugin's intake skill plus what teamrig's own repository adds to it.
---

# Take in issues and pull requests on teamrig

The steps are the plugin's [intake skill](../../../plugins/teamrig/skills/intake/SKILL.md): triage, best fix first,
the area reviews, reading an outside diff before any checkout, the state with the words, design issues, what needs
the maintainer. Follow it whole; this page holds only what teamrig's own repository adds. Contributors follow
[CONTRIBUTING.md](../../../CONTRIBUTING.md), and [the guide for outside people](../../../docs/issues-and-pull-requests.md)
is the page you point them to.

## teamrig's beliefs

The beliefs the intake skill holds every report to are these:

- **Generic for every user**: a fault in one integration or one setup is that integration's.
- **Convenience first**, everything under `~/.teamrig`, nothing local hardcoded, no keystroke injection.
- **Every OS**: Windows, Linux and macOS behave the same, or the difference is the OS's and documented.
- **The house rules**: typed code with no casts, tests with the change, small signed commits ([CLAUDE.md](../../../CLAUDE.md)).
- **The design and the code**: [What a change is held to](../../../CONTRIBUTING.md#what-a-change-is-held-to).
- **Every AI CLI**: weigh each fix by `dev-every-ai-cli`.

## This repository's specifics

- **Labels** come only from `.github/labels.json`; a form left half empty gets `needs-format`, a newcomer's issue
  `good first issue`, and work we take on the accept label (`github.acceptLabel`, `teamrig` by default).
- **Never checked out on this host**, besides the kinds the intake skill names: a pull request touching `.npmrc`,
  `.githooks/`, `tools/`, `.github/`, `.claude/`, `.claude-plugin/`, `CLAUDE.md` or guard code. It runs with your
  GitHub token, your Claude Code login and `~/.teamrig`.
- **What the release makes**: version and dist commits. `main` holds no dist and the release pull request sets the
  version, so an outside author drops both when rebasing onto `main`.
- **A security hole** posted in public moves to a private advisory, as [SECURITY.md](../../../SECURITY.md) says.

## A change to how sessions live

teamrig runs many sessions on one host, and a change tried in one long-lived session can pass there and break a team.
So a change, an outside one or our own, that touches **session start, hooks, restore, reopen, the queue or pane
registration** is approved only with these three in its approval ask, each about the head asked for. The code of an
outside change to these paths never runs on a maintainer's host, so its proofs 2 and 3 are made by reading:

1. **The regression list**: [regression-check](../../../plugins/teamrig/skills/regression-check/SKILL.md), naming every
   dependent with a test or a one-line reason. Its instances row asks about many sessions: two taking the same thing
   at once, one stopped while it holds a claim, a slow host where a hook meets its time limit, and a session reading
   what belongs to another.
2. **A spec that fails on the old code**: run it against `main`'s version of the changed code and against the head, and
   give both results. A spec that only loads a new module fails there for the wrong reason and proves nothing.
   For an outside change: a reading that names the assertion `main` fails and why, plus green CI on the head.
3. **A many-session run** of the head, several sessions of one scratch team doing the changed thing at the same moment,
   or the reason the change cannot reach a second session. For an outside change: that reason, always.

An ask that lacks one is sent back. For an outside change the maintainer who takes it in makes all three, and
asks its author only for what the author can add, such as a missing spec. Specs that CI does not run, such as
`plugins/teamrig/hooks/register.test.ts`, run on `main` after the merge and before the release that carries the
change; its task stays verifying until they pass. A new head after a rebase keeps the three when `git range-diff`
shows only `main`'s own changes; else make them again.

Last verified: 2026-12-27
