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

Last verified: 2026-12-05
