# The queue as JSON

`teamrig queue --json` prints the host queue as one JSON object on one line and runs nothing. It is for a tool that
shows the queue, such as a pane: read this line rather than the host lock's own files, whose layout may change in any
release.

## Contents

- [Reading it](#reading-it)
- [The object](#the-object)
- [Every step](#every-step)
- [Running](#running)
- [Waiting](#waiting)
- [Finished](#finished)
- [A merge's checks](#a-merges-checks)

## Reading it

- `version` is 1. It rises only when a field is renamed or removed. A field added keeps the version, so ignore the
  fields you do not know.
- Times are UTC ISO strings (`2030-01-08T10:05:00.000Z`); durations are milliseconds.
- `reason` and `outcome` are open strings: a new value may come in a later release, so show one you do not know as
  it is.
- A part teamrig could not read shows less, never a refusal: a run record, status file or log that is gone or
  damaged leaves its fields null.

## The object

<!-- describes: src/cli/commands/queue-json.ts -->

| Field | What it holds |
| --- | --- |
| `version` | 1 |
| `at` | when the line was printed |
| `running` | the steps holding the host now, oldest start first |
| `waiting` | the line, in the order steps are let in |
| `finished` | the newest 20 steps that ended or were refused, newest first |

## Every step

Each entry of the three lists has these fields:

| Field | What it holds |
| --- | --- |
| `id` | the step's ledger and lock ticket id |
| `session` | the session that queued it |
| `team` | the team it was queued from, when its detached run is known; else null |
| `task` | the register task it works for, or null |
| `priority` | that task's priority (0 is p0), or null |
| `kind` | `build`, `test`, `lint`, `push`, `merge`, `deploy`, `ship` or `other` |
| `what` | its `--what` |
| `run` | the detached run it runs in (`--detach`), or null for a step run in a tab, and for a step from an older teamrig that did not record its run when its process runs several |
| `log` | that run's log, with forward slashes, or null when `run` is null |
| `merge` | for a merge, its last read of its pull request's checks ([below](#a-merges-checks)); else null |

## Running

| Field | What it holds |
| --- | --- |
| `startedAt` | when it took its turn |
| `lane` | `small` for a `--small` step, else `heavy` |
| `aside` | true while a merge waits on its checks with its share set aside (`teamrig step-away`) |
| `holdsShipSlot` | true for a ship, merge or deploy on the host; false while set aside, as the slot is free then |
| `limitAt` | when its run limit kills it, its time set aside not counted (a set-aside step's moves on while it waits), or null for a step from a teamrig that did not record its limit |
| `estimateMs` | the median run time of the last 20 passed steps of its kind, or null with fewer than 3 |

## Waiting

| Field | What it holds |
| --- | --- |
| `position` | its place in the line, from 1 |
| `arrivedAt` | when it joined the line |
| `waitingOn` | `{ reason, text, since }`: what it waits on, or null for a step that has not said |

`reason` is one of `lock`, `line`, `draining`, `memory`, `commit`, `freeze`, `check`, `session`, `heavy-cap`, `cpu`,
`ship-slot`, `small-cap`, `cutoff`, `all-core` or `after` (a task the step must follow is not finished yet).

Its `text` says it in words, as `teamrig pipeline` does.

## Finished

| Field | What it holds |
| --- | --- |
| `startedAt` | when it took its turn, or null for a step that never ran |
| `endedAt` | when it ended or was refused |
| `exitCode` | its exit code, or null for a step that never ran |
| `outcome` | `passed` (`merged` for a merge), `failed`, `timed-out`, `killed`, `refused`, `withdrawn` or `stopped` |
| `reason` | its log's last `DONE`, `FAILED`, `REFUSED`, `TIMED OUT` or `STOPPED` line, or the refusal's reason; else null |

A step is `killed` when its shell ended under it (exit 129) or it died with no end line of its own.

## A merge's checks

A merge run by a ship tool writes what it last read of its pull request to the status file teamrig names in
`$TEAMRIG_STEP_STATUS`; `merge` shows it, or null before the first read.

| Field | What it holds |
| --- | --- |
| `pr`, `url` | the pull request's number and page, or null before it is opened |
| `repo` | the repository, `owner/name` |
| `head` | the commit its checks run on, or null |
| `checkedAt` | when the checks were last read, or null |
| `checks` | each check: `name`, `status` and `conclusion` in GitHub's words, and `startedAt`, `completedAt` and `url`, each null when not read |
| `verdict` | the merge's own reading: `waiting`, `passed`, `failed` or `rerun`; null when it wrote none |

Example, one merge running and one test waiting, pretty-printed here:

```json
{
  "version": 1,
  "at": "2030-01-08T10:00:00.000Z",
  "running": [
    {
      "id": "m1", "session": "alpha", "team": "app", "task": "T7", "priority": 1, "kind": "merge", "what": "T7 merge",
      "run": "20300108-095000-9002", "log": "/kit/teams/app/state/deploys/detached/20300108-095000-9002.log",
      "merge": { "pr": 12, "url": "https://example.test/pull/12", "repo": "org/app", "head": "abc123",
        "checkedAt": "2030-01-08T09:59:00.000Z", "checks": [], "verdict": "waiting" },
      "startedAt": "2030-01-08T09:51:00.000Z", "holdsShipSlot": true, "limitAt": "2030-01-08T10:36:00.000Z",
      "estimateMs": null, "lane": "heavy", "aside": false
    }
  ],
  "waiting": [
    {
      "id": "w1", "session": "bravo", "team": null, "task": null, "priority": null, "kind": "other", "what": "npm test",
      "run": null, "log": null, "merge": null, "position": 1, "arrivedAt": "2030-01-08T09:55:00.000Z",
      "waitingOn": { "reason": "heavy-cap", "text": "the heavy steps running", "since": "2030-01-08T09:55:00.000Z" }
    }
  ],
  "finished": []
}
```
