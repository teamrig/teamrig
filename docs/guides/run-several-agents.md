# Run several AI coding agents on one repository without conflicts

Two AI coding agents in one folder overwrite each other's files. Give each its own folder and the trouble moves to the
merge: two branches change the same lines, or merge cleanly and break the build together. This page is the way of
working that avoids both, with plain git first, for any agent, then what teamrig does for each step.

- [Why agents collide](#why-agents-collide)
- [One worktree for each agent](#one-worktree-for-each-agent)
- [Split the work by files](#split-the-work-by-files)
- [Find a clash before the merge](#find-a-clash-before-the-merge)
- [Merge one branch at a time](#merge-one-branch-at-a-time)
- [Take turns on the machine](#take-turns-on-the-machine)
- [The same steps with teamrig](#the-same-steps-with-teamrig)
- [What teamrig does not do](#what-teamrig-does-not-do)

## Why agents collide

| What happens | Why | What prevents it |
| --- | --- | --- |
| An agent's edit disappears, or a commit holds another agent's half-done work | they share one folder and one git index | a worktree for each agent |
| A merge conflict | two branches changed the same lines | work split by files, small branches, merged often |
| The merge is clean and the build breaks | one branch renamed what the other still calls | tests run again on the rebased branch, one merge at a time |
| Tests fail only while other agents work | several full test runs share one CPU, one port or one database | heavy steps in turns |

## One worktree for each agent

A git worktree is a second folder of the same repository, with its own branch and its own index. Make one for each
agent, from the newest main:

```sh
git fetch origin
git worktree add -b feat/signup-form ../app-signup-form origin/main
```

Start the agent in that folder. Untracked files do not come along: copy the `.env` it needs and install the
dependencies there. Once the branch is merged, remove the folder with git, not by deleting it:

```sh
git worktree remove ../app-signup-form
```

## Split the work by files

A worktree keeps agents apart while they work. Only the split keeps their branches apart when they merge.

- **Cut by area, not by layer.** "The signup form, its API route and its tests" is one task. "All the routes" and "all
  the tests" are two tasks that meet in every file.
- **Name the files in the prompt:** what the agent may change, and what belongs to another agent.
- **Put the shared change first.** A new type, a database migration or a rename that others build on is one small task,
  merged before the others start.
- **Give shared files one owner.** The lockfile, the route table and the translations file clash most often. Let one
  agent change them, or merge those changes alone.
- **Keep branches short.** A branch merged the same day has less main to catch up with than one merged next week.

## Find a clash before the merge

Git can try a merge of two branches without touching any folder (git 2.38 or later):

```sh
git merge-tree --write-tree --name-only feat/signup-form feat/billing
```

It exits 0 when they merge cleanly, and 1 with the names of the files in conflict when they do not. Run it on any two
branches while both agents still work: a clash found then is a message to one agent, not an hour of repair.

## Merge one branch at a time

Each merge moves main, so the next branch was tested on a main that is gone. For every branch, in turn:

1. Fetch, and rebase the branch onto the newest main.
2. Let the agent that wrote the branch resolve its conflicts: it knows what its change is for.
3. Run the tests again on the rebased branch. This step finds the clean merge that breaks the build.
4. Merge, then start the next branch at step 1.

After a conflict, run the tests of every file that both sides changed too. A resolution that drops a few lines of the
other side still compiles.

## Take turns on the machine

Four agents that each start the full test suite slow one another until tests time out, and a time-out looks like a
bug. Let one heavy run go at a time, and give each worktree its own port and test database.

## The same steps with teamrig

[teamrig](../../README.md) runs a team of AI CLI sessions on one machine: each has a name, its own tasks and an inbox.
For the steps above:

| Step | With teamrig |
| --- | --- |
| A worktree for each agent | `teamrig worktree add --task T12` makes it from the newest main, names the branch from the task and runs your repository's setup in it. `teamrig worktree remove` removes it safely |
| One owner for each piece | [every task has one owner](../how-it-works.md#a-tasks-life), and only the owner moves it |
| The shared change first | `teamrig update T13 --after T12` plans one task after another |
| A clash found early | Starting a task names each other task whose branch changes one of the same files and tells its owner, and `teamrig check` flags `OVERLAP` while two tasks in progress share files with no order agreed. With [GitHub sync](../github-sync.md#a-pull-request-in-conflict) on, the session whose pull request starts to conflict with main gets an inbox line, and `teamrig pr conflicts` names the files |
| One merge at a time | [`teamrig merge`](ship-from-many-sessions.md#merging-a-branch) takes the host lock, rebases onto the newest main and pushes with your pre-push hook, or runs your own merge command, such as a pull request's. When main moved meanwhile, it rebases and pushes again |
| Turns on the machine | [`teamrig queue`](ship-from-many-sessions.md#one-host-lock) runs builds and test runs as the host's memory and CPU allow |

To try it, [install teamrig](start-here.md#install) and ask for a team in your project folder.

## What teamrig does not do

- It does not split the work for you. It names two tasks whose branches change the same files, not whether their lines
  clash: use the `git merge-tree` line above on two branches you doubt.
- It does not resolve a conflict. `teamrig merge` names the files, leaves the branch as it was and stops, and the
  session that owns the branch rebases it by hand.
- `teamrig merge` tests the rebased branch only through what you gave it: a pre-push hook, or a merge command that
  waits for your checks. With neither, run the tests yourself after the rebase.
