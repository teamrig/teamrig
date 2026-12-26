---
name: dev-ship-change
description: Land a finished teamrig change through small signed commits with Conventional subjects, a plain push through the local gate and a rebase-merged pull request.
---

# Ship a change

The steps every repository shares (a branch per change, the description, one merge flow, a rebase back to the same
branch) are the plugin's [ship-change skill](../../../plugins/teamrig/skills/ship-change/SKILL.md); these are teamrig's
own on top of it.

1. Before you build, settle the change's reach (CONTRIBUTING.md, Where a change lives): `plugin` by default, so a
   team's value is a config key with a default and a how-to is a plugin skill; `contributors` for what every sender
   of a change meets; `dev-only (<why>)` only for the maintainers' own tooling; `team` for one team. Write it in the
   task's description, with each AI CLI's verdict, `needed`, `covered` or `n/a` (`dev-every-ai-cli`).
2. Work on a branch cut from the newest main: `git fetch origin && git switch -c <branch> origin/main`, named
   `<type>/<id>-<slug>` such as `feat/t12-parse-input` (CONTRIBUTING.md, Branches and releases). A worktree works
   too: `teamrig worktree add --task <id>` names the branch and runs the setup, or `git worktree add -b <branch>
   <path> origin/main`, then `npm ci` in it.
3. Commit each logical change once its step passes, with `git commit -s`. Subjects are Conventional Commits,
   `<type>(<area>): <what>` with the area optional (`feat(cli): ...`, `fix(ship): ...`, `docs: ...`); the
   `commit subjects` check fails any other (CONTRIBUTING.md, Branches and releases). A commit past 400 changed non-test lines or 15
   non-test files carries a `Large-commit: <reason>` line.
4. Commit no dist: main ignores `plugins/teamrig/dist`. `npm run build` writes it for the specs and checks that load
   it, and the release workflow builds it and publishes it to the `preview` branch, along whose chain the `release`
   branch, which stable installs read, moves.
5. Never raise the version in `plugins/teamrig/.claude-plugin/plugin.json` or `src/core/version.ts`: the release
   pull request does, from the subjects. While the version is 0.x, a `feat` or a breaking change (`!`) raises the
   minor, a `fix` or `perf` the patch, so pick the type for what the change does for users.
6. `git push -u origin <branch>`, alone: the pre-push hook is the gate. It runs the local gate's scope
   (`tools/ci/local.ts`, its lists in `tools/ci/local-checks.ts`) on the committed tree, about a minute; GitHub CI
   runs the whole suite on the pull request. No `npm run check` before it: on a shared host that repeats the whole
   suite, 20 min or more, and holds every queued step behind it. Never `--no-verify`.
7. Open the pull request and fill in the template (`.github/pull_request_template.md`): its `## Reach` and
   `## Risks` always ([What a change is held to](../../../CONTRIBUTING.md#what-a-change-is-held-to)). A pull request
   `tools/ship` opens takes its text from `--note-file`: give that file a `## Reach` and a `## Risks` section. The
   merge opens no pull request without them (`pullSections` in
   `tools/ship/repos.json`), refusing before it waits on any check; one already open without it merges with a warning
   line. The repository is public, so `ship.ts merge` and `ship.ts pr` scan that file and the commit subjects with the
   private-data scrub and refuse a finding (its file and line named) before the approval or anything is posted. The
   `## Reach` line starts with `plugin`, `contributors`, `dev-only (<why>)` or `team`, and a dev-only change
   of `tools/` or a dev skill adds `Plugin carrier: #<n>` or `Plugin carrier: none: <why>`; `ship.ts merge` and
   `ship.ts pr` refuse any other, the same way. The repository is public: a security fix's branch name, commits, description, comments and test names
   describe the hardening, never how to get past the old code, nor the private report or review by its id
   ([SECURITY.md](../../../SECURITY.md)). It is rebase-merged once every check passes on its head, and the branch is
   deleted. The merge then removes the linked worktree it ran for and its local branch, through `teamrig worktree
   remove --delete-branch`; a `KEPT` line says why one stays (changes in it, a later commit, a program inside it) and
   gives the command to run by hand. Git-ignored files go with it, and a step still queued to run there finds it gone:
   pass `--no-delete-local` when work is still owed in that worktree.

A change that touches session start, hooks, restore, reopen, the queue or pane registration asks for its approval with
the three proofs of the [intake skill](../dev-github-intake/SKILL.md#a-change-to-how-sessions-live).

## Traps

- Queue a `tools/ship` run without `--merge` as `--kind test`, and only a `--merge` run as `--kind ship`: the queue
  refuses a run whose kind does not fit, as only a merge moves main and holds the host's one ship slot.
- Main moved while you worked: the merge catches the branch up itself (`tools/ship/merge.ts`), dropping a
  `build: rebuild the plugin dist` commit a branch cut before main stopped tracking the dist still carries. When it
  refuses, rebase onto `origin/main` by hand.
- A catch-up, a ship's re-run or a hand rebase goes back to the same branch and pull request with
  `--force-with-lease`, never a new branch. Copies an older ship pushed as `<stem>-N` are closed once a merge or
  `ship.ts pr` holds the newest one, when the new head carries all their work commits, with a comment linking it
  (`tools/ship/superseded.ts`). One with work the new head lacks stays open, and the merge's warning line names the
  commits.
- `tools/ship` builds the dist only to run the checks and commits none, as main tracks none; a run without
  `--merge`, for an approval, leaves the work alone on the head.
- The local gate proves a committed tree, so it refuses uncommitted changes: commit or stash them first.
- The pre-push hook's light checks leave the suite to CI: a failing spec shows on the pull request, not at the push.
  Reproduce such a failure with the failing spec alone, or `npm run check`; never run it as a step before a push.
- With `"mergeChecks": "changed"` on the repository in `tools/ship/repos.json`, the pre-push hook and the `--merge`
  run take the short checks (scrub, invisible characters, DCO, size rule, commit subjects) and leave the typecheck
  and every spec to required CI: read its checks until all are green, and fix a failure on the same branch.
  A change to the gate itself (hooks, workflows, `tools/ci`, `tools/ship`, `tools/lib`, `tools/scrub`, `tools/dco`,
  `tools/build`, the push guard, the package or a tsconfig) adds the specs that witness CI itself
  (`CI_WITNESS_SPECS` in `tools/ci/gate-specs.ts`), and a build input the build and the plugin tests. A refusal saying
  a spec file or a check "printed nothing for <n> s, so it was stopped" names what hung: look into that one.
- The hook scans every pushed commit first (`scrub: pushed`), also what a later commit removed: a finding there is
  fixed by rewriting the commit that adds it, not by a new commit. Push to a remote by its name, not its URL.
- A missing sign-off: `git commit --amend -s` for the last commit; the `commit-msg` hook from `npm run setup` catches
  it before the push.
- A branch you pushed yourself gets no pull request from your own gh login: only the ship token may open one. Run
  `node tools/ship/ship.ts pr <repo dir> --head <branch> --approved <sha> --note-file <pr.md>`: it opens the pull
  request of origin's head when that head is the approved sha, or the approved head only rebased (the same work
  commits, patch for patch), and clears on that approval as a merge would. It takes the merge's title and body, runs
  no gate, merges nothing and prints the URL (an open one is found, not opened again).
- The pull request is dressed from the branch's task (`tools/ship/pull-task.ts`): titled `T<n>: <issue title>`, a
  `Closes` line for its issue (none when the note says `Part of #<n>` or `Refs #<n>`, as a slice's must), and the
  repo's labels for its priority, its type and the issue's area. A task with no ref opens none: link its issue first
  (`teamrig update T<n> --ref gh:<owner/name>#<n>`). A `local:` ref is titled by its first commit subject and closes
  nothing.
- An approved head rebased by the merge keeps its approval when `git range-diff` is all `=` apart from the dist and
  what `tools/ship` masks: the version token of a version file, and a release stamp on a line the change adds (a
  config migration's `firstRelease`, a `since <version>` in a Markdown file or the config schema) set to the version
  the change ships in. Any other edit to a version file, or a stamp of any other version, needs a new approval.

Last verified: 2026-11-20
