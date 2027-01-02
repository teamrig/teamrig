# Case records

A case record keeps what a team learned from one bug, incident, owner-decided task, reopened task, dead end or change, so a
later session does not repeat a step that was already corrected. The design was agreed in
[#2539](https://github.com/teamrig/teamrig/issues/2539); [#2931](https://github.com/teamrig/teamrig/issues/2931)
builds its first step. This page describes the file format and the store, for anyone who reads or writes the files
outside teamrig.

Contents:

- [Where they live](#where-they-live)
- [The file](#the-file)
- [The header](#the-header)
- [The body](#the-body)
- [The store](#the-store)
- [Drafts and the confirm](#drafts-and-the-confirm)
- [Drafts from the handover](#drafts-from-the-handover)
- [What comes next](#what-comes-next)

## Where they live

One Markdown file per record in the team's `cases/` folder, beside `tasks/` and `handover/`, named
`C<n>-<slug>.md`: `C<n>` is the record's id, numbered per team, and the slug comes from its title when it was
written. A file is never renamed. The folder travels with a team move. The files are the source of truth: the
recall index of a later step is built from them and never written back.

## The file

A JSON header between a `---json` line and a `---` line, then the body:

```markdown
---json
{
  "v": 1,
  "id": "C3",
  "kind": "bug",
  "title": "A stale lock kept the sync from writing",
  "status": "draft",
  "tasks": [],
  "links": ["https://example.com/pull/7"],
  "areas": ["sync", "locks"],
  "decidedBy": "api",
  "at": "2026-12-04T15:00:00.000Z",
  "context": { "model": "some-model", "cli": "some-cli", "teamSize": 4 },
  "supersedes": []
}
---
## Situation

The sync stopped writing.

## What was done

## What failed

## Why

## What changed
```

## The header

The header is held to [`case-record.schema.json`](../../plugins/teamrig/case-record.schema.json), which ships with
the plugin; teamrig runs the same checks itself.

| Field | What it holds |
| --- | --- |
| `v` | The format, `1`. A field added later raises it. |
| `id` | `C<n>`. |
| `kind` | `bug`, `incident`, `decision` (an owner-decided task), `reopen` (a task reopened after done), `dead-end` (an approach tried and given up, so recall can say not to try it again) or `change`. |
| `title` | One line, at most 200 characters. |
| `status` | `draft` until the session that owns it adds the why, then `confirmed`, or `dropped` when that session turns the draft down (the file stays). Only confirmed records are recalled. |
| `tasks` | The task ids it is about. |
| `links` | Pull requests, evidence and other pages it names. |
| `areas` | Area tags (`sync`, `locks`): lower case letters, digits and `-`. |
| `decidedBy` | The session that decided it, or `owner`. |
| `at` | When it was written, a UTC time. |
| `context` | Who wrote it: `model`, `cli` and the team's size then (`teamSize`). |
| `supersedes` | The ids of records it replaces. Which record replaces this one is worked out by a reader, never written here. |
| `change` | On a `change` record only: its own fields, which [#2590](https://github.com/teamrig/teamrig/issues/2590) sets. |

A header with a field the format does not know is refused, so an older teamrig reads a newer file as newer and
leaves it alone instead of rewriting it without that field.

## The body

A record of any kind but `change` holds the sections Situation, What was done, What failed, Why and What changed, in
that order. A `change` record holds What changed, Why, Expected effect and Measured effect. A section with nothing in
it yet is a bare heading.

## The store

teamrig reaches the records through one port with four calls: list (with filters by kind, status, area and task),
read one by id, add a draft, and update one. Adding takes the next id under the team's lock, counting every id a
file in the folder names, a broken one too, so no id is given twice. An update does three things only: it confirms a
draft with its why, or drops a draft with why not, either written into its Why section, or it sets a change record's
measured result. Only a draft is confirmed or dropped, and no call deletes a record. A line of a section's text that
would read as a section heading (`## `) is kept with a backslash before its `#`, so it never splits the record's
sections. A listing names each file it leaves out and why (a header that does not read, a newer format, a name that
is not `C<n>-<slug>.md`, two files with one id, a header holding another file's id), so a broken record shows up
rather than going missing; an update refuses each of those files too.

## Drafts and the confirm

When a task is set done, teamrig drafts a record for it if it is a bug (`bug`), a critical bug (`incident`), a task
done before and opened again (`reopen`) or a task the owner decided or asked for (`decision`), one draft a done in
that order. No other finished task gets one. The draft takes its situation, what was done, what failed and what
changed from the task's title, note, evidence and bug review, and its links from the web links those name; its Why
stays empty. `set` names the draft, and the owning session (the session that decided it, here the task's owner; for
a record the owner decided, the owner of its first task, or the lead when the register holds that task nowhere)
confirms it in one step with
`teamrig case confirm C<n> --why "<why>"`. `teamrig check` flags `CASE-UNCONFIRMED` on a draft still unconfirmed
`register.check.caseDraftAfterHours` (24) after it was written. A draft that cannot be written warns and leaves the
done as it is. Only `set` drafts: a task an issue tracker sync closes gets no draft. A line of the task's text or of
the why that would read as a section heading (`## `) is kept with a backslash before its `#`, so it never splits
the record's sections.

## Drafts from the handover

A handover may name the work block's decisions and dead ends in a `## Decisions and dead ends` section, a line each:

```markdown
## Decisions and dead ends

- decision: Keep period.json as it is until the fix ships (T12)
- dead-end: Retrying the write hid the stale lock (T14, T15)
```

The ask for the handover names the section; it is optional, so a handover without it is still taken as ready. At the
fresh start, teamrig writes each line as a draft record of that kind, decided by the session, linked to the tasks the
line ends with, and lists the drafts in the start's note. The fresh session settles each, also one about a peer's
task, since it holds the context the why needs: `teamrig case confirm C<n> --why "<why>"` keeps it, `teamrig case
drop C<n> --why "<why not>"` turns it down, and the file stays either way. At most 10 lines become drafts; a line
past them, one that does not read as a decision or a dead end, or one holding a secret (the shapes `--why` is
refused for, `register.secretPatterns` included) is counted in the note, never written. A line an earlier start
wrote (the same session, kind and title) is not written again; the note names its record.

## What comes next

The stale rule for a superseded record waits on the design of #731.
Recall itself is step 2 of #2539. Its index (#3903) can be built and asked in the code, from the case records, memory
notes, skills and task notes, into files of the team's state folder that are safe to delete, and `teamrig recall
"<question>"` asks it and `teamrig recall --rebuild` builds it; keeping it up to date by itself and the hook that
offers a past case are still to come.
