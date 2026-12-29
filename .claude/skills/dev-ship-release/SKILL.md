---
name: dev-ship-release
description: Merge the teamrig release pull request like any pull request, on the lead's approval of a release task at its head, through ship.ts merge --release.
---

# Ship a release

The `release` workflow (`.github/workflows/release.yml`) keeps one release pull request open through release-please:
it raises the version in `plugins/teamrig/.claude-plugin/plugin.json` and `src/core/version.ts` and adds the notes to
`CHANGELOG.md`. `tools/ship/repos.json` names its branch and changelog under the repository's `release` key.
teamrig-pane's release pull request (its own release-please, component `teamrig-pane`) merges the same way, with the
pane's main checkout as `<repo dir>`: it raises the pane's plugin manifest and its release-please manifest, and the
release check reads any `plugins/<name>/.claude-plugin/plugin.json` as a version file (T4821).

Once the `teamrig-release` App is set up (variable `RELEASE_APP_ID`, its key in environment `release-merge`), the
`release merge` workflow (`release-merge.yml`) merges the release itself when ci passed on its head, and comments the head, paths
and checks it passed. The steps below are for a head its gate refused (its run's summary says why) or a repository
without the App: read that summary first, and fix the cause before approving. The gate passes only a release the App
opened: one the job token opened is closed once, so the next release run opens it again with the App's token
(T5390).

1. Add a release task for the session that ships releases, saying which version it ships, and read the pull
   request's head: `git fetch origin` and `git rev-parse origin/<release head>`, the head `repos.json` names.
2. Wait until every required check passed on that head, then set the task waiting on the lead's approval, naming the
   head's sha: `teamrig set T<id> --status waiting --waits approval:<lead> --note "release <version> at <sha>"`.
3. Once approved, from the session that owns the task, queue the merge as a ship run:
   `node tools/ship/ship.ts merge <repo dir> --release T<id> --approved <sha>`. It reads the head from origin, refuses
   it before its gate when it changes anything but the version raises and the changelog's new notes (naming
   the path, `tools/ship/release-pull.ts`), proves its checks as the repository's gate does, and rebase-merges it,
   or, when `repos.json` sets `"queue": true` under `release` (teamrig does: main's merge queue rule refuses the
   direct merge of the bot-pushed release change), puts it in the merge queue at that sha and waits for it to land.
   Written as `teamrig queue --kind merge --light --detach --session <you> --what "..." --task T<id> -- node <abs shipTool>
   merge <abs main checkout> --release T<id> --approved <full sha>`, it is a ship role call the route allow lets run
   with no permission prompt (T4672); any other shape goes to the permission check.
4. The next run of the release workflow tags main and publishes the plugin to the `preview` branch: check that the
   new tag and release exist before you set the task done. Stable takes it at its next daily move
   (`release-promote.yml`); a hotfix goes at once when you approve its preview tag and sha and the workflow runs by
   hand with both. The same run's `npm` job then publishes that stable's installer to npm, and its `npm-watch` job
   fails on any npm version that job did not make; a bad npm version is fixed forward the same way, or deprecated,
   never unpublished.

## Traps

- `--release` takes no `--head` and no `--note-file`: the branch is the one `repos.json` names, and the merge never
  opens the pull request. With none open it refuses: the release workflow opens it on its next run.
- Main moved past the head: release-please rewrites the head only at a preview slot's start, on a run by hand of the
  release workflow (T5186), or once the ci of a head that cannot merge in its slot ended (a release merged in it, or
  its ci failed: T6044), and then only when main gained a commit its changelog shows. When
  every commit main gained is a hidden type (`docs`, `style`, `chore`, `refactor`, `test`, `build`, `ci`) with no `!`,
  no `BREAKING CHANGE` or `Release-As` footer and no edit of release-please's config or manifest, the merge rebases
  the head onto main itself, pushes it to the same branch with a lease on the approved sha, and merges it on the same
  approval once its checks pass (T5055). When release-please wrote the head again on a newer main, the merge keeps the
  approval of the head `--approved` names as long as both heads hold only a release, and prints both (T5117): keep
  `--approved` at the approved sha and wait for the new head's checks. The repo dir must be clean for the rebase.
- Runs held for approval: the release tool pushes its branch with the workflow's token, and the runs that push
  starts may be held for a maintainer's approval (`action_required`), so the required checks never report. The merge
  reads them first and pushes the head again itself, rebased onto main with `--force-rebase` (a new sha, the same
  diff, a lease on the approved sha), keeps the approval as for a caught-up head, and merges once the new runs pass
  (T5915). A head it pushed that is still held is refused with the runs' links: approve them there, or ask the lead.
- A hand edit on the release branch (a fixed note, a stray file) is refused like any other path; release-please
  writes the head again at the next slot's start, dropping the edit.
- The approval clears only the task's owner, from its own tab, at the approved sha; a merge from another session is
  refused as for any branch.
- To stop a release from merging by itself, put the label `release: hold` on it (T8213) with
  `teamrig issue label <owner/name#n> --add "release: hold"`, which makes the label where the repository lacks it.
  The `release merge` run then pauses, whatever the checks say. Once the label is off, start `release slot` by hand,
  or the release waits for its next hourly run, which can come hours late.
- Two routes a person approves do not read that label: `ship.ts merge --release`, and the auto-merge the `auto-merge`
  workflow switches on, which lands a release once it is approved on the site and green. So approve no held release
  there, look for an approval already given when you set the hold and dismiss it, and check for a hold before you queue
  `ship.ts merge --release`.
- The hold belongs to one number: a release closed and opened again under a new one has no hold until you set it again.

Last verified: 2026-12-29
