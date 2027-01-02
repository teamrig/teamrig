# GitHub sync

`teamrig issue sync` brings the issues of your GitHub repositories into the task list, one way only. Each open issue
written by the repository's people, or accepted by them ([Whose issues become tasks](#whose-issues-become-tasks)),
becomes a task (source `github`, ref `gh:<owner>/<name>#<number>`), and its title, description (the issue's body),
priority and open or closed state follow GitHub on every run. An issue labelled `design` makes its task, if it has no
type, a design task (`--type design`); the label taken off later, at agreement, leaves the task a design task, and a
type your team gave stands. The sync never goes the other way: it never creates,
edits, comments on or closes anything on GitHub, and a task added with `teamrig add` stays on your machine. The
writes are all run by hand: `teamrig issue migrate` moves tasks you choose to new issues, once
([Moving your tasks to issues](#moving-your-tasks-to-issues)), `teamrig issue reply`, `teamrig issue label`,
`teamrig issue edit`, `teamrig issue assign` and `teamrig issue close` answer, label, rewrite the description of,
assign or close one issue or pull request ([Commenting on, labelling and closing](#commenting-on-labelling-and-closing)), and `teamrig issue links` puts the
task tree on the issues ([Linking issues as the task tree](#linking-issues-as-the-task-tree)). GitHub is the
only host teamrig writes to so far. Each run also reads the repositories' pull requests and tells each session what
happened to its own ([Pull request news](#pull-request-news)), tells it when someone on GitHub names one of your
users with an `@` ([Mentions of your users](#mentions-of-your-users)), and tells each task's owner, and each session
following the item, the new comments, reviews, labels and closes of its issue or pull request
([Activity on your tasks](#activity-on-your-tasks)). It can also watch workflows you name and wake you when one fails
on its default branch ([Failed workflow runs](#failed-workflow-runs)).

Setting it up takes three steps: list the repositories, give teamrig read access to their issues, then preview and
write. After that it runs on its own within a minute of a change on GitHub while your sessions work, and reminds you of an issue waiting
long for your answer ([Answer times](#answer-times)).

## 1. List the repositories

Add a `github` block to the team config (`~/.teamrig/teams/<team>/config.json`):

```json
"github": {
  "repos": ["acme/web", "acme/api", "globex/site"],
  "sessions": { "acme/web": "web", "acme/api": "api", "globex/site": "web" },
  "owners": { "octocat": "api" },
  "closedDays": 14,
  "probeSeconds": 60
}
```

| Key | What it does |
| --- | --- |
| `repos` | The repositories to read, as `owner/name` (at most 20). Empty turns the sync off. |
| `sessions` | Optional. The session that owns each repository's issues, so each session sees the issues of its own repositories. One session can own several. |
| `owners` | Optional. A GitHub login to a session: an issue assigned to that login goes to that session, whatever its repository. |
| `areaOwners` | Optional. A label to a session, such as `"area:cli": "cli"`: an issue with that label goes to the session of its area, whatever its repository. Matched without case; when an issue carries several, the first listed here wins. `teamrig issue label` makes a label listed here that a repository lacks, in one area colour and description. |
| `closedDays` | How many days back closed issues are read, to finish their tasks. Default 14. |
| `probeSeconds` | How often it asks GitHub whether a repository changed, in seconds: 0, or 30 to 3600. Default 60; 0 leaves the sync to `teamrig issue sync --yes`. |
| `acceptLabel` | Optional. The label that lets an issue by someone outside the repository become a task ([below](#whose-issues-become-tasks)). Default `teamrig`. |

Who owns a new issue's task: the session of its first assignee listed in `owners`; else the session of its first
label listed in `areaOwners`, so a person's pick beats the area; else its repository's session in `sessions`; else
the lead. An `area:` label on open issues that `areaOwners` lacks shows the lead one AREA-UNMAPPED in `teamrig check`
per label, from what the last writing sync read, so the map is fixed once rather than issue by issue. After the
import the owner is the team's: reassigning the task in teamrig sticks. So is
closing it: a task the team sets done or dropped while its issue is open stays closed until the issue changes on
GitHub after that (reopened, edited or commented on). Once the register archives such a task (finished over 8 days
ago and in no current week plan), the issue stays its while GitHub has not changed it since that task's last change:
the sync adds no new task for it. Once the issue changes after that, the sync adds a new task for it, whose note
names the archived one.

### Whose issues become tasks

Anyone can open an issue on a public repository, so teamrig takes only the issues of people you trust:

- **The repository's people.** An issue whose author GitHub ties to the repository as its owner, a member of its
  organisation or a collaborator becomes a task at the next sync.
- **Anyone else's, once accepted.** An issue by any other author (one with a merged pull request too) waits until
  someone other than its author adds the `acceptLabel` label, `teamrig` by default (any case). Only people with
  triage rights can label an issue; a label put on by a bot, a workflow or an issue template does not count.
- **A workflow's issue waits too.** An issue a GitHub Actions workflow or another app opens waits for the label like
  an outsider's, since a workflow may copy an outsider's text into it.
- **An edit undoes the accept.** When the title or body changes at or after the label went on, whoever edited it,
  the issue is not accepted any more. Once you have read the new text, remove the label and add it again.

An issue that counts neither way writes nothing. A task the sync already added for one keeps its text: its priority
and open or closed state still follow GitHub, its title and description stay as they are. The priority is the issue's
most urgent `p<n>` label your levels list. No label makes a task p0 or a blocker: both wake their owner past the
budget, so only a session of the team sets them, with `teamrig update --priority`. teamrig itself labels an issue
only `p1`, `p2` or `p3` (a blocker or a p0 as `p1`), as it creates no label but its own.

## 2. Give teamrig read access

teamrig reads and writes issues through the GitHub CLI, [`gh`](https://cli.github.com), with **a token saved for
each owner** (the `acme` in `acme/web`), or for one repository, handed to `gh` for that run only. It never uses the
`gh` login (`gh auth login`) in its place, which may reach more than the token was given: an owner with no saved
token, or one the credential store cannot read (a locked keyring, for one), stops with a `FAILED` line naming the
store and the fix, and nothing runs for it. `teamrig issue sync` reads the other owners on.

### What each command needs

Give the token only what the commands you run need:

| Command | Repository permissions |
| --- | --- |
| `teamrig issue sync` | **Issues: Read-only** and **Pull requests: Read-only** |
| `teamrig issue migrate` | **Issues: Read and write** |
| `teamrig issue reply`, `teamrig issue label`, `teamrig issue edit`, `teamrig issue assign`, `teamrig issue close` | **Issues: Read and write** and **Pull requests: Read and write** (a pull request's comments, labels, description, assignees and state are written through its issue) |
| `teamrig issue links` | **Issues: Read-only** for the preview, **Issues: Read and write** with `--yes` |
| `teamrig issue intake` | **Pull requests: Read-only** (the paths a pull request changes) |
| `teamrig github advisory collaborators` | **Repository security advisories: Read-only** for the preview, **Repository security advisories: Read and write** with `--yes` |
| `teamrig github advisory accept` | **Repository security advisories: Read-only** for the preview, **Repository security advisories: Read and write** with `--yes` |
| `teamrig issue sync` with [`github.failedRuns`](#failed-workflow-runs) | also **Actions: Read-only** on each watched workflow's repository |

### Why one token per owner

A fine-grained GitHub token belongs to one *resource owner*: your personal account or one organisation. It can never
reach the repositories of another owner. So a team that reads `you/tool` and `your-org/app` creates two tokens, one
for each owner. teamrig finds each by its name, `teamrig-gh-<owner>`, so no config names them.

### A token for one repository

To give one repository fewer rights than the rest of its owner's, or a token of its own, save a token under
`teamrig-gh-<owner>.<name>`, both in lowercase: `teamrig-gh-acme.web` for `acme/web`. For each repository teamrig
reads the repository's own token first and its owner's token only when none is saved. A repository token it cannot
read stops that repository with a `FAILED` line: the owner's token, which may reach more, never stands in for it.
The `ACCESS` line names which one a command used (`ACCESS acme/web: read with the token saved as
teamrig-gh-acme.web`). Only a person saving or removing a token changes which one reaches a repository: no config
maps repositories to tokens. A `teamrig gh` run that reaches several repositories of one owner (two `-R` values, or a
folder with two remotes of that owner) is refused when any of them has a token of its own: name one with `-R`.

A repository token changes which token teamrig picks; it does not cap what the owner's token can reach. For the
repository to really have fewer rights, leave it out of the owner token's repository selection on GitHub too, since
a call that reaches the owner as a whole (such as a GraphQL query) runs on the owner's token.

### Create a token

Do this once per owner:

1. On GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Token name**: `teamrig-<what>` with dashes, e.g. `teamrig-issues`. **Expiration**: 90 days is a fair balance.
3. **Resource owner**: the owner of the repositories, e.g. `acme`.
4. **Repository access**: **Only select repositories**, and pick the ones in `github.repos`.
5. **Permissions → Repository permissions**: what [each command needs](#what-each-command-needs), for the sync
   alone **Issues: Read-only**. GitHub adds **Metadata: Read-only** by itself. Give it nothing else.
6. **Generate token** and copy it. GitHub shows it only once.

For an organisation, an organisation owner may have to approve the token before it works; until then GitHub refuses
it.

### Save it

Save the token in your system's credential store under `teamrig-gh-<owner>`, the owner in lowercase (or
`teamrig-gh-<owner>.<name>` for [one repository](#a-token-for-one-repository)). Each command asks
for the token and shows nothing as you paste it. Run it in a terminal window of your own:

| System | Save | Remove |
| --- | --- | --- |
| Windows (Credential Manager) | `cmdkey /generic:teamrig-gh-acme /user:teamrig /pass` | `cmdkey /delete:teamrig-gh-acme` |
| macOS (keychain) | `security add-generic-password -U -s teamrig-gh-acme -a teamrig -w` | `security delete-generic-password -s teamrig-gh-acme` |
| Linux (Secret Service, `libsecret-tools`) | `secret-tool store --label=teamrig-gh-acme service teamrig-gh-acme` | `secret-tool clear service teamrig-gh-acme` |

On Linux without `secret-tool`, teamrig reads through the `gh` login.

## 3. Preview, then write

```sh
teamrig issue sync          # shows what it would do, writes nothing
teamrig issue sync --yes    # writes it
```

The preview is also the check that access works. It says once per owner how that owner's repositories are read:

```text
ACCESS acme: read with the token saved as teamrig-gh-acme
REPO acme/web: 2 to add, 0 to change, 5 unchanged
ADD new gh:acme/web#7 p1 web: "Fix the login redirect"
ADD new gh:acme/web#9 p2 web: "Add search to the docs"
LEFT OUT acme/web: 1 open issue(s) by people outside the repository wait for someone to add the "teamrig" label: #12
REPO acme/api: 0 to add, 0 to change, 3 unchanged
ACCESS globex: read with the token saved as teamrig-gh-globex
REPO globex/site: 1 to add, 0 to change, 0 unchanged
ADD new gh:globex/site#4 p2 web: "Broken footer link"
PREVIEW nothing was written; teamrig issue sync --yes writes the above as github
```

A repository that cannot be read gets a `FAILED` line saying what to fix; its tasks stay as they are and the other
repositories are read on. A `LEFT OUT` line names, by number only, the open issues by people outside the repository
that no one accepted yet (at most 20, then how many more); their text is never printed. `teamrig issue sync --repo
acme/web` reads one repository only.

GitHub gives one answer only so many label and title changes, and leaves out the rest without saying so. The sync reads
a page that came back short again in smaller pages, so an accepted issue is not left out on a busy repository. When one
issue alone has more changes than GitHub gives, a `NOTE` line counts it, and the sync reads it as one with no label
history: an issue by someone outside the repository then stays left out.

A repository renamed or moved to another owner keeps its issue numbers, and GitHub answers its old name with the new
one. When the sync would add an issue whose number a task holds under a repository not in `github.repos`, it reads
that name once a run; when it is now the listed repository, the issue matches that task and adds none:

```text
MOVED acme/old is now acme/web: its issues match the 12 task(s) holding refs under acme/old; teamrig refs apply points them at acme/web
```

A read that fails fails that repository, so no issue the sync could not tell apart is added.

The same run first imports any other tracker your team config has a `connectors` section for: today Jira's projects
(`connectors.jira`), each with its own `ACCESS`, `REPO` and `PREVIEW` lines and tasks of source `jira`. A Jira section
that is wrong or cannot be read gets its own `REFUSED` or `FAILED` line, and GitHub is read on; `--repo` reads GitHub
alone.

A Jira issue becomes a task only when its trust rule lets it in, the way a GitHub issue needs an author inside the
repository. By default a reporter is inside when their account is a site account (Jira's `atlassian` kind, not a
`customer` or an `app`), and only on a project anonymous users cannot browse: on one anyone may browse, a `NOTE` line
says so and no default applies, so only a rule the team wrote lets anyone in. `connectors.jira.trust` sets the rule:

```json
"trust": {
  "inside": [{ "accountType": ["atlassian"] }],
  "never": [{ "accounts": ["5b10ac8d82e05b22cc7d4ef5"] }],
  "edits": "inside",
  "projects": { "ENG": { "inside": [{ "accounts": ["5b10a2844c20165700ede21g"] }] } }
}
```

- `inside` lists the matchers that let a reporter in: `accountType` names account kinds, `accounts` names account ids
  (a display name is never a matcher; anyone can copy one).
- `never` keeps a reporter out whatever `inside` says; a project's `never` adds to the site's.
- `edits` (`inside` by default) drops an issue's trust when someone not inside edited its title or body; `any` keeps
  it.
- `projects.<KEY>` gives one project its own `inside`, `never` or `edits`.

An anonymous or hidden reporter is always kept out, and so is an issue whose edit history could not be read whole: a
fact the import cannot read never lets an issue in. A wrong `trust` key is refused and reads as nothing inside, never
as the wider default. The preview says what the rule did with one `TRUST` line per reason and a `REPORTER` line for
each reporter it let in, marking `NEW` those no `--yes` took yet. The issues whose history could not be read share
one line, each distinct failure shown once with its count, at most three:

```text
TRUST acme/eng: 2 let in, the reporter matches inside (accountType atlassian): jira:ENG-1 jira:ENG-2
TRUST acme/eng: 1 kept out, the reporter matches never (accounts): jira:ENG-3
TRUST acme/eng: 3 kept out, its edit history could not be read whole (Jira answered 500 x2; a page past the cap x1): jira:ENG-4 jira:ENG-5 jira:ENG-6
REPORTER acme/eng: 5b10a2844c20165700ede21g (Dana Reporter) let in 2 issue(s), NEW since the last --yes
```

`teamrig issue sync --yes` takes the reporters it lists, so the next preview marks only reporters who are new since.

Every import, GitHub's and each other tracker's, makes tasks only of the team's issues by default: those assigned to
one of the team's people (on GitHub the logins `github.owners` maps, on Jira the accounts `connectors.jira.people`
names, else the signed-in account), and those carrying a label of `sync.scope.labels` (`teamrig`) or the accept label.
GitHub still reads its whole open list, as before, since answer clocks, claims, security and mentions need every
issue; the scope cuts only what becomes a task. The issues of the team's active tasks there are always kept, so a
narrower scope never closes a task. A `SCOPE` line counts the issues the tracker gave outside the scope, which were
dropped, and until a person takes a place's scope, another says what it reads and the key that reads every open
issue. `sync.maxOpen` (200) caps the open tasks one tracker's import holds and
`sync.maxNewPerSync` (50) the adds of one run, across its repositories or projects; past either, a `CAPPED` line says
how many wait for a later run. To import every open issue, as before, set `"sync": { "scope": { "all": true } }`.

A Jira project whose work sits with no one assigned and no label can name its own pick in place of the people and
labels: write it in `connectors.jira.projects` as `{ "key", "pick": { "jql": "<text>" } }` beside the plain keys.

```json
"projects": ["WEB", { "key": "ENG", "pick": { "jql": "component = Platform AND status != Done" } }, { "key": "OPS", "pick": { "jql": "filter = 10042" } }]
```

The import then reads `project = "ENG" AND (<text>)`, so a pick never reaches another project, and the `SCOPE` line
names it. Its quotes and parentheses must balance, and it may hold no `ORDER BY`, `;` or line break; a pick that
breaks a rule is refused by its place (`projects[1].pick.jql`) and the project is left out. To read a board, name the
board's filter (`filter = <the filter's id>`, shown on the board's settings): a `{ "board": <id> }` pick is refused,
since reading a board needs a Jira Software scope the sign-in does not ask for. A new or changed pick is a new
scope, so an automatic run holds it until a person's `--yes`. `sync.scope.all` still reads the whole project.

A person takes each place's scope: an automatic run (`--auto`) adds no task at a place whose scope is new or wider
than the one last taken, says `HELD` with how many issues wait, and gives the lead one inbox line per scope; the
held place's tasks still change and close. `teamrig issue sync` shows what would come in, and `teamrig issue sync
--yes` takes the scope, after which automatic runs add again. A scope the same or narrower passes on its own. So a
team upgrading, or widening `sync.scope`, runs `--yes` once. When a tracker's list stopped before its end, at its read
limit, the `REPO`, `HELD` and lead's lines say `at least` the count of adds: an issue it never read may be one more.
A place taken out of a tracker's section (on Jira, a project dropped from `connectors.jira.projects`) is read no
more, and a `LEFT SCOPE` line counts its open tasks, which stay as they are: the import closes or holds none of them,
and naming the place again brings them back in. That is the one way to read nothing of a project; a trust rule's
`import` key is refused.

### Signing in to Jira

`connectors.jira.signIn` picks how a site is signed in to; either way the credential is saved as
`teamrig-jira-<site>`, the account's e-mail, a colon and the token, and a run with none says the command that saves
it.

- `scoped-token` (the default, and what a value teamrig does not know reads as): a scoped API token, made at
  [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens)
  for the app Jira. Atlassian offers such a token only granular scopes, and one needs every scope each endpoint the
  connector signs lists, so tick these 25: `read:application-role:jira`, `read:avatar:jira`,
  `read:comment.property:jira`, `read:comment:jira`, `read:field-configuration:jira`, `read:field.default-value:jira`,
  `read:field.option:jira`, `read:field:jira`, `read:group:jira`, `read:issue-details:jira`, `read:issue-meta:jira`,
  `read:issue-security-level:jira`, `read:issue.changelog:jira`, `read:issue.transition:jira`,
  `read:issue.vote:jira`, `read:issue:jira`, `read:project-role:jira`, `read:project:jira`, `read:status:jira`,
  `read:user:jira`, `write:attachment:jira` (Jira's create-issue endpoint lists it), `write:comment.property:jira`,
  `write:comment:jira`, `write:issue.property:jira` and `write:issue:jira`. The five `write:` scopes serve only
  teamrig's writes to Jira (opening, editing, commenting on, labelling, assigning or closing an issue): a site teamrig
  only syncs from (`teamrig issue sync`) gets the 20 `read:` scopes alone. A scoped token signs in only at Atlassian's
  gateway, so teamrig first reads the site's cloud id, unsigned, from `https://<site>.atlassian.net/_edge/tenant_info`,
  then sends each signed request to `https://api.atlassian.com/ex/jira/<cloud id>/rest/api/3`. A `401` says the token
  may have expired or be a classic one; a `403` names the scopes.
- `classic-token`: a classic API token, sent to the site's own host. It has no scopes, so the line that says how to
  save it starts with a warning, and so does every run's `ACCESS` line:

```text
ACCESS acme: read with the classic API token saved as teamrig-jira-acme. Signed in with a classic (unscoped) Atlassian token: it can do anything your account can. A scoped token or OAuth limits it to this connector's scopes.
```

A team that saved a classic token before `signIn` existed signs in as `scoped-token` now and gets a `401` naming the
key: set `"signIn": "classic-token"` to keep it, or save a scoped token instead.

## Then it runs on its own

Once the repositories are listed, nobody needs to run it. When a session of the team starts or ends a turn, its hook
makes sure the team's one `teamrig issue watch` runs, starting it hidden in the background when none does. Every
`probeSeconds` (60) the watch asks GitHub whether each repository's issues, pull requests or Actions runs changed. It
sends the answer it got last time, so GitHub answers "not modified" when nothing changed, and that answer does not
count against the rate limit. Only when something changed does it run `teamrig issue sync --auto`, so a new issue
reaches its owner within about a minute while an idle repository costs nothing.

- After a sync that failed, the next waits 15 minutes; a repository the watch cannot ask is synced every 15 minutes, so
  its failure still reaches the lead.
- The watch stops 10 minutes after the team's last session closed; the next session to start brings it back.
- It also stops after 24 hours, and the next hook starts a fresh one, so it never runs old code for long.
- One runs per team: it holds `state/connectors/github/watch.json` with its process id and kit version, and a second one
  started by mistake stops at once. After an update, the first hook of the new kit takes the lease over and starts
  the new code; the old watch stops at its next round.
- Everything GitHub remembers between runs (the sync's state, the watch's lease, the answer clocks, claims, follows,
  the push count and the CI log ends) lives in `state/connectors/github/`, like any connector's. A teamrig before
  that kept them straight in `state/` as `github-*.json` and `github-ci/`; the first GitHub command or hook of a newer
  one moves them there, and a file already in the new folder wins. A tab still on the older teamrig keeps writing the
  old paths until it restarts.

- Each session with new tasks gets one inbox line, for example
  `github: GitHub sync added 1 task(s) for you: T42 gh:acme/web#7 "Fix the login redirect"`.
- `teamrig list` shows such a task with its issue: `T42 open, p1, owner web, from gh:acme/web#7 | Fix the login redirect`.
- A repository that cannot be read is told to the lead's inbox once, with the `FAILED` reason, and again when every
  repository reads again; it is not repeated at every run.
- An outsider's issue left out for the first time is told to the lead's inbox once, by ref only, for example
  `github: GitHub sync left out 1 new open issue(s) by people outside the repository: gh:acme/web#12; add the
  "teamrig" label to one on GitHub to make it a task at the next sync`.
- Each new issue is scored against the issues the register mirrors, as `teamrig issue similar` scores them: the run
  prints a `DUPLICATES T43 gh:acme/web#8: gh:acme/web#7 T42 0.52 at or above 0.35 (github.similarThreshold)` line, or
  `none`, for each, and the watcher gets one inbox line naming only the new issues with candidates, by ref, never woken,
  so it judges a few look-alikes instead of every issue. No GitHub call: the score reads the register alone.

### Pull request news

Each run also reads every open pull request of each repository, and those changed since the last automatic run, and
compares them with what that run kept. The news is a pull request opened, merged or closed unmerged, or one that
starts to conflict with its base, to fail its checks, or gets approved or changes requested, and, with
`github.activity` on (the default), one whose checks pass after failing or running. Each is told once, never again
while it lasts; the first run on a repository only notes what is there. Failing checks are told once per head commit and
failed job, though the checks read pending in between: a new commit that fails is told again, and so is a re-run that
fails again.

- It goes to the owner of the task the pull request's branch names (`t42-login` names T42) when one of the team's
  own authors pushed that branch to the repository itself: the repository's owner, or a login in `owners`. A
  collaborator or member the team never listed counts as an outsider, since write access lets anyone push a
  `t<id>-` branch. A fork's or an outsider's pull request, or a branch that names no task, goes to
  `github.watcher` in the team config; unset, the session holding a service role with `issue close`, the one that
  answers on GitHub; else the lead. Who watches is staffing, not a permission: the lead sets it with
  `teamrig config set github.watcher <session>`, which refuses a name that is not one of the sessions.
- Such a pull request that just opened also becomes a task of the watcher's, so it stays on a list until someone
  answers it: source `github`, ref `gh:<owner>/<name>#<number>`, priority `p2`, due 24 hours after it opened (a
  contributor's pull request's answer target, UTC). Its title is `Pull request: <title>` for an author inside the
  repository (its owner, a member or a collaborator) whose title holds no secret shape, else
  `Pull request <owner>/<name>#<number> by <author>`: an outsider's title stays on GitHub. Its description names the
  pull request, its author and when to answer it by. A ref a task already holds gets no second task. A run with
  `--yes` or `--auto` writes it (`PULL TASKS <repo>: 1 added`); the dry run prints the `ADD` line it would write. The
  status push names such a task `PULL`, not `UNLISTED`, while its pull request is open; set it done once you answered.
- That watcher may approve a pull request's head alone, and teamrig's own ship merge takes that approval, only when
  every path the branch changes is one of `pushGuard.lowRiskPaths` (docs text and pictures by default, never test code, which runs on the host; a team adds its own
  feature folders) and none of `pushGuard.sensitivePaths`, the generic review paths or `pushGuard.reviewPaths`. Any
  other path, a new one too, waits for the security reviewer's approval of that head. This holds for every task the
  watcher owns: its own changes as well as outside pull requests.
- With `github.activity` on, the same news also goes to the owner of the task holding the pull request or an issue
  of the same repository it closes (a `Fixes #12` link GitHub knows), whatever its branch or author, and to each
  session following it (`teamrig follow`). Such a copy never wakes.
- Each session gets one inbox line, for example
  `github: GitHub pull requests: gh:acme/web#20 "Fix the login redirect": conflicts with its base (rebase it onto the
  newest base and push it back to the same branch with --force-with-lease)`. A conflict, failing checks or changes
  requested on the session's own pull request (a `t<id>-` branch of one of the team's authors, not a fork) also wake
  the session (when `wake.enabled`); a merge, a close, an approval, green checks, an outsider's conflict, red checks
  or changes requested, and an outsider's new pull request, which is the watcher's intake work, wait for its next turn.
- A conflict says the way out: on one of the team's own pull requests, a rebase onto the newest base pushed back to
  the same branch with a lease, so it stays one branch and one pull request; on an outsider's, the
  `teamrig pr conflicts` line that names its files, to comment the rebase it needs or take the change over
  ([A pull request in conflict](#a-pull-request-in-conflict)).
- When the checks of a session's own pull request start failing, the run reads the end of each failed job's log
  (`gh run view --job <id> --log-failed`, at most 5 jobs a run) and writes it to
  `~/.teamrig/teams/<team>/state/connectors/github/ci/<owner>-<name>-<number>.md`, one file per pull request, the newest
  failure replacing the last: per job its name, its failed step and the last 20 lines, secrets redacted, fenced as
  data. A `FLAG log ...` line above the fence names what in those lines is worth a look before anyone acts on it, such
  as a command that installs a package the team does not use. The inbox line names each job, its step and that file, for example
  `checks failing ("test" at "Run tests"; log end in .../acme-web-20.md)`. An outsider's or a fork's red checks get no
  log read. Reading the logs needs **Actions: Read-only** on the token; without it the file says why.
- GitHub gives a failed job's log only once its whole run has ended. Until then the file and the line say so, and each
  later automatic run tries again while the checks still fail. Once every log is read, a second line,
  `log of its failing checks is out`, names the jobs that failed by then, and wakes the session as the first did.
- Checks that fail only because GitHub cancelled a job before any step of it ran (no runner took it, for one), and a
  summary job that failed after it, say nothing of the change: the line says so, names the jobs and
  `teamrig ci rerun`, and wakes no one. A job of the same commit that really fails later is told and wakes as usual.
- A run by hand prints the news as `PULL NEWS <session>` lines and keeps nothing, so the automatic run still tells it.
- A repository whose pull requests cannot be read gets a `FAILED <repo> pull requests:` line; its issues still sync,
  and what was last read of its pull requests is kept, so nothing is missed once it reads again.

### Mentions of your users

Each automatic run also reads the comments, review comments, reviews and issue or pull request bodies of each
repository written or edited since the last automatic run, and looks for an `@` naming one of your users: a login in
`github.owners`. A mention counts only where GitHub itself would notify for it, so not inside code or a `>` quote.

- The first automatic run that reads a repository starts its scan there: nothing written before it is told.
- Each new mention goes to one session: the owner of the task holding the issue (or, for a pull request, of the task
  a team author's `t<id>-` branch names, else of the task holding an issue it closes), else the session `github.areaOwners` gives one of its labels, else
  the session `github.owners` maps the mentioned login to, else the watcher (above). The inbox line
  names the item, the logins, the author and the link, with up to 300 characters of the text around the mention,
  quoted as data, a character that is not drawn standing as its escape: `github: GitHub gh:acme/web#9 mentions @octocat: visitor wrote at https://github.com/acme/web/issues/9#issuecomment-2, it says "could you look?"`.
  Text that looks like it holds a secret is left out, with only the link.
- A mention wakes its session (when `wake.enabled`), but at most once per issue or pull request every 30 minutes; the
  rest arrive unwoken.
- A post by one of your users never routes, and neither does an edit that keeps a mention it already routed: an edit
  that adds a login routes only that login.
- One run reads at most 10 pages of 100 posts per list and the reviews of 20 pull requests. A busier repository is
  read up to that point; the watcher gets a `GitHub mentions of <repo> cut off` line, and the next run goes on from
  there.
- A repository whose posts cannot be read gets a `FAILED <repo> mentions:` line and is told to the lead like any
  failing repository; its scan goes on from where it was once it reads again.
- A run by hand reads no posts.

### Activity on your tasks

With `github.activity` on (the default), each automatic run also tells the owner of the task holding an issue or pull
request what else happened on it since the last run. It uses what the run already read, so it costs no GitHub call.

- Each new comment, review comment and review goes to the task's owner, in one inbox line per session per run, for
  example `github: GitHub activity: gh:acme/web#9 comment by visitor at https://github.com/acme/web/issues/9#issuecomment-4`.
  A post that asks a question (a `?` outside code and quotes) wakes the owner (when `wake.enabled`), at most once per
  item every 30 minutes; the rest wait for its next turn. A post already told as a mention is not told again.
- One account may post for a person and for the sessions of several teams, so a post by one of your users (a login in
  `github.owners`) or by the account the sync reads with goes by the footer it ends with
  ([its hidden marker](#commenting-on-labelling-and-closing) names the team). A post with this team's footer, or one naming no team,
  is your own and is not told. One with no footer is a person's and is told like any other, as
  `comment by octocat (a person: no teamrig stamp)`; one naming another team is told as
  `comment by a session of team core as octocat`. A review with no words is not told, and with `github.stamp` off no
  post without a footer is: nothing tells it from your own. On any other account the footer counts for nothing, as
  anyone can paste one.
- A close, a reopen, and each label put on or taken off an issue a task holds go to its owner in one line that never
  wakes, for example `github: GitHub issue changes: gh:acme/web#9 closed, labelled "help wanted"`. Not told: a close
  while the task is already done or dropped (the team closed it) and a reopen while it is still open, teamrig's own
  `status:` and `design` labels, and a label one of your users put on last. The first run that sees an issue only notes
  it, so turning the feature on tells nothing of the past.
- The pull request news of a task's pull request, or of one closing its issue, reaches the owner too
  ([Pull request news](#pull-request-news)).
- A session can follow any issue or pull request of `github.repos`: `teamrig follow acme/web#9` (at most
  `github.followMax`, 20 by default), `teamrig follow --list`, `teamrig unfollow acme/web#9`. It then hears all of the
  above for that item, never woken.
- With `github.activity` off, none of these lines go; mentions, and pull request news to the branch's owner or the
  watcher, still do.

### Security issues

An open issue labelled `security` (any case, set by the issue form or by a maintainer) goes to its task's owner,
else where the import would route it, an outsider's left-out report too. The automatic run wakes that session with a
line naming only the issue's ref and URL, never its title, which may describe the hole, and pages the owner through
the page webhook the team's `alerts` name (`teamrig page test` checks it). Each issue pages once ever: the sync
state keeps every number paged for good, so a label set after the issue was imported pages too, and one that stays
open, is closed and reopened, or loses the label and gets it again never pages again. A run pages and wakes for at
most 3 such issues; anyone can open issues with the form, so the rest of a burst go to the lead in one line and one
page that count them and name their refs (ten at most), and their sessions are not told. When no page goes, the lead
is woken with why.

### Failed workflow runs

A workflow whose failure needs a hand soon, a release or a publish, say, can be watched. Name it in
`github.failedRuns`, as `owner/name/file.yml` of a repository in `github.repos`, with the sessions to tell:

```json
"github": { "failedRuns": { "workflows": ["acme/web/release.yml"], "notify": ["release-owner"] } }
```

Each automatic run reads the latest finished run of each watched workflow on its repository's default branch, with the
owner's token, which then also needs **Actions: Read-only**. A run that ends failed, timed out, cancelled or never
started, after one that passed or as the first one read, wakes each session in `notify` (the lead when it names none)
with a line naming the workflow, the commit and the run's link, and pages the owner through the `alerts` page webhook;
when no page goes, the lead is woken with why. A cancelled run counts as failed: a watched run cancelled by hand, or
by a newer run that never ends, did not do its job. A workflow that keeps failing is not told again; its next passing
run is told once, unwoken. A run waiting on a person changes nothing.

A scheduled workflow that stops running, or one disabled, would otherwise read as one that keeps passing. Give it a
number of hours (2 to 720) in `staleHours`, and its newest finished run ending longer ago than that is told and paged
like a failure, once, naming when that run ended:

```json
"github": { "failedRuns": { "workflows": ["acme/web/release.yml"], "staleHours": { "acme/web/release.yml": 26 } } }
```

A run within the hours again is told once, unwoken. A failing workflow is never also told as stale, and a workflow
not named in `staleHours` never goes stale (the default). A workflow GitHub does not show (renamed,
removed, or a token without Actions: Read) fails the run, which the lead hears once, as for a repository it could not
read. Only sessions of your own team are told: a team above hears it through your lead. With no workflow listed (the
default), nothing is read.

## Answer times

Each sync that writes (`--yes` or the automatic one) also times how long each open issue and pull request has waited
for an answer of yours, so nobody outside waits unseen. A thread waits from the first post by someone outside the
team after your last reply, so a "any news?" follow-up does not restart the wait. A post counts as yours when its
author is a login of `github.owners` or the account that owns the repository; an outside contributor given
collaborator access still waits on you. A team whose `github.owners` names no one counts every member's, owner's and
collaborator's post as its own. A bot's post counts as nobody's. On a pull request a review counts as a post, once
submitted; a draft waits on nobody until it is marked ready for review. The target depends on the thread:

| Thread | Answer within |
| --- | --- |
| labelled `security` | 4 h |
| labelled `bug` | 24 h |
| a pull request | 24 h |
| on an issue one of your tasks tracks | 24 h |
| any other: a feature ask or a question | 72 h |

An active contributor's thread runs on a faster clock: 6 h [replies.activeTargetHours], or its kind's target when
that is shorter, so a security report keeps its 4 h. Someone is an active contributor when they authored a pull
request into one of your repositories, from outside the team, opened or updated in the last 30 days
[replies.activeDays], or when `replies.contributors` lists their login. The sync keeps each such author's newest pull
request time in `connectors/github/contributors.json` under the team's state folder, so a merged pull request's author
stays active for the whole window. The 75% reminder of a faster clock wakes the session that answers it, once per
wait, as does the GH-LATE line at its target, and each line says `(bug, active contributor)`. Set
`replies.activeTargetHours` to a kind's target or more to turn the faster clock off for that kind.

- At 75% of the target, the session that answers it (the owner of the task tracking it, else the one its import
  would go to; for a pull request, the one its pull request news goes to: the owner of the task its branch names,
  else the watcher) gets one inbox line, without a wake, for example `github: gh:acme/web#9 (bug) has waited 18 h for
  an answer of ours, since 11-15 08:00 UTC; answer it in words in its thread by 11-16 08:00 UTC, its 24 h target, or
  GH-LATE goes to you, and to the lead from 11-17 08:00 UTC`. Several threads reaching 75% in one sync make one
  line for that session, with their count and the first three by when each falls due: `github: 12 threads
  wait for an answer of ours: gh:acme/web#3 (security, by 11-16 03:00 UTC), ... and 9 more; ...`.
- At 100%, that session gets one GH-LATE line, without a wake but on a faster clock, once per wait: `github: GH-LATE
  gh:acme/web#9 (bug) has waited 24 h for an answer of ours since 11-15 08:00 UTC, past its 24 h target: answer it in words in its thread by
  11-17 08:00 UTC, or it goes to the lead`. Several reaching it in one sync make one line, as the reminders do. A
  wait assigned to a session (`teamrig replies assign`) tells that session in place of the routed owner, as it
  answers the wait; one assigned to the lead or off the team goes by the routed owner, as one not assigned does.
- A second window after that, as long as the target and at most 24 h (by the default targets a security report 8 h in
  all, a bug 48 h, a feature ask 96 h), `teamrig check` shows the lead `GH-LATE gh:acme/web#9 (bug, web) has waited 48
  h ...; web was told at 11-16 08:00 UTC ...`. A thread the lead answers itself, or whose session is not on the team,
  goes to the lead at 100%. Several late threads make one GH-LATE with their count and the oldest three (`GH-LATE 12
  threads waited past their answer target ..., oldest first: ...`). The lead is told once, and again only when
  a newer wait comes to it: answering any of them, the newest included, tells nothing new while others stay late. Once
  none was late for two hours, the next late thread is told again, however old.
- Your answer, or the issue or pull request closing, stops the clock. A repository that cannot be read keeps its clocks until it can.
- Jira issues are timed the same way, by the same targets, once the import reads them: a run that writes clocks the
  open issues of each project it read, only those its scope lists, so a clock of an issue that leaves the scope stops.
  Jira names no tie between a commenter and the project, so a comment is yours only when its account is the signed-in
  one or an account id `connectors.jira.people` names; any other is an outsider's, and an app's counts as nobody's.
  Jira's rows read `jira:ENG-1`; a run that reads no GitHub keeps GitHub's clocks as they were.- `teamrig stats` shows the W your GitHub-linked tasks used on its `GITHUB` line. That number stays in teamrig:
  nothing is posted to GitHub.

The clocks live in `state/replies.json` in the team's folder, one row per thread naming its tracker; a clocks file an older teamrig kept is read until the next sync writes it. Reading them costs no GitHub call: `check` reads
what the last sync kept.

`"probeSeconds": 0` turns the automatic sync off, and stops a running watch at its next round. `TEAMRIG_GITHUB=off`
turns every sync off on one machine, but only for a watch started after it is set: a running watch keeps the
environment it started with, so set `probeSeconds` to 0 to stop it.
`teamrig issue sync --yes` still works at any time.

## Moving your tasks to issues

To move a team's task list to GitHub, say before a repository goes public, `teamrig issue migrate` opens one issue per
task you choose. Issues are public on a public repository, so you write each one's wording yourself, in a row file
of JSON lines. The [write-issue skill](../plugins/teamrig/skills/write-issue/SKILL.md) has the steps for a body a
contributor can take alone: what binds the work, the sections, sub-issues for a goal, labels, and the read-back.

```text
{"id": "T12", "decision": "issue", "repo": "acme/web", "type": "bug", "priority": "p1", "title": "Login redirect loops", "body": "After a sign-in the page redirects back to the login form."}
{"id": "T15", "decision": "local", "reason": "names a customer"}
```

```sh
teamrig issue migrate rows.jsonl --out preview.md    # writes nothing but the preview
teamrig issue migrate rows.jsonl --yes               # opens the issues
```

- **No task ids on GitHub.** A task id numbers your team's own list and means nothing to a reader of the issue, so
  a row whose title or body names one (`T12`, `bravo/T12`) refuses the file; link other issues by `#number`. The
  issue carries only its title, body and labels: the task finds its issue through its ref, which is never posted.
- **Every post passes one check.** A row whose title or body holds a secret, private data, a session's name, "our
  side", one of your `publicText.words` or a character that is not drawn refuses the file too. A role phrase such as
  "the lead" is only told to you as a `NOTE`, as an issue may describe the product with it.
- **Preview first.** Without `--yes` nothing is written. `--out` writes a page with every issue in full (repository,
  labels, title, body), the tasks kept local with their reasons and the rows it skips, for a reviewer. The output
  counts the issues to open and names the live tasks no row covers (`NO ROW`).
- **Each issue is linked.** `--yes` opens the issues in row order, each labelled with its type and priority, and sets
  the task's ref to `gh:<owner>/<name>#<number>`, so the sync that follows adds no second task. A task whose ref is
  not an issue gets its issue in the ref's place (`REPLACES` in the preview); the update's note keeps the old ref,
  so the task's history still has it.
- **Safe to rerun.** The first failure stops the run (`FAILED` or `REFUSED`, then `STOPPED`); fix the cause and run it
  again: a task that holds its issue already is skipped, and so is a finished task or a repository not in
  `github.repos`.
- **A service role may run it.** The owner may give a session `issue migrate` in a service role (`teamrig roles
  grant github --holder <id> --commands "issue migrate" --yes`): its tab then runs `teamrig issue migrate
  <rows file> --yes --session <id>` past the permission check when the rows file sits in one task folder
  (`teamrig files T<id>`). Each issue row counts toward the role's daily cap, and a file with more rows than the
  room left is refused. The register lets it link any session's task of the team holding no issue to its new issue,
  the ref alone, never a task kept local (`local: <why>` stays its owner's or a leader's call).
- **Write access, for this run only.** The token of each owner needs **Issues: Read and write**. Set it back to
  Read-only once the issues are open, unless you comment on, label or close issues with it; the sync needs nothing
  more.

## Commenting on, labelling and closing

`teamrig issue reply` posts a maintainer's reply with the state it names (see [Replying](#replying)), `teamrig issue
assign` adds assignees, `teamrig issue label` adds and takes off its labels (where the repository lacks it, it makes
first, with a `MADE` line, the `design` label, a label the repository's `.github/labels.json` defines, with that
file's colour and description, or a label `areaOwners` names, in teamrig's one area colour and description when that
file does not define it; any other label must already be there), and `teamrig issue close` closes one, first posting
its `--comment` when given; a pull request closes
unmerged. `--reason completed`, `not-planned` or `duplicate` says why it closed (GitHub keeps it on an issue only);
`--duplicate-of` closes it as a duplicate of another issue of the same repository, which GitHub links as the
original. `teamrig issue edit` replaces the body (the description) with the text of a file, so a spec of many lines
keeps its shape; the title, state and labels stay, and GitHub keeps the old body in the edit history. `teamrig issue
assign` gives one to its takers, at most 3 logins added and taken off together: it reads the item's labels and
refuses an add to a design issue but for the logins in `github.designAssignees` (such as the team owner every design
issue goes to), and reads each login as one GitHub may assign to that item (someone with access to
the repository, or someone who took part in it, such as a commenter asking to take it), refusing one it would drop.
Each names its target as `owner/name#number`.

Each text teamrig posts (a comment, a close comment, a claim reply, a migrated issue, a replaced body) ends with a
one-line footer, `Made with teamrig <version>` linking to the project, then a hidden marker naming the team that posted it,
`<!-- teamrig-stamp team=<team> -->` (a text posted outside a team carries the bare `<!-- teamrig-stamp -->`). The
marker is how a later write finds the footer: posting a stamped text again, or editing a body read back with its
footer, keeps one footer, at the current version and naming the team that wrote it last. It also
tells the sync your team's own posts from a person's on the same account
([Activity on your tasks](#activity-on-your-tasks)). A text the footer would push past the 65,536 characters GitHub
holds is posted without it. A team that wants no footer sets `github.stamp` to false.

```sh
teamrig issue reply acme/web#7 --body-file reply.md --status 'in review' --followups none --pr 9
teamrig issue assign acme/web#7 --login octocat
teamrig issue label acme/web#7 --add "type: bug,p1" --remove "needs triage"
teamrig issue edit acme/web#7 --body-file spec.md
teamrig issue assign acme/web#7 --add octocat
teamrig issue close acme/web#12 --comment "Merged as #14 with your commits credited. Thank you!"
teamrig issue close acme/web#15 --duplicate-of acme/web#7
```

```text
ACCESS acme: writes with the token saved as teamrig-gh-acme
COMMENTED acme/web#12
CLOSED acme/web#12
```

- **Only the team's repositories.** A repository not in `github.repos` is refused before anything runs.
- **Checked text.** An empty text, one past 65,536 characters, one that looks like it holds a secret, one that holds
  private data (a path inside a home folder, an e-mail address, an IPv4 address or an internal host name, the shapes
  teamrig's own commits are scrubbed for), one that names a task id (`T12`: link issues by `#number`) or a session of
  the team, or one that holds a word of `publicText.words` or a character that is not drawn is refused, and nothing is
  posted; the same holds for the file `teamrig issue edit` reads. A role phrase such as "the lead" is refused in a
  comment; in a body it only prints a `NOTE`.
  A whole private range such as `10.0.0.0/8` passes, and so does a single direction mark beside a number or a sign, as an
  editor of right-to-left text writes it; any other is refused: one between two letters or digits, two or more in a
  row, any in a label.
- **Nothing half done.** When the comment fails, nothing is closed. When the close fails after the comment was
  posted, the `FAILED` line says so: rerun `teamrig issue close` without `--comment`, so the comment is not posted
  twice.
- **No new labels.** Each label to add must already be one of the repository's: teamrig reads it first and changes
  nothing when one is missing, as GitHub would make a new label from a typo. Make it on GitHub first. Labels to add
  go in one call, then each to take off in turn; the first failure stops it and says what it already changed.
- **Access.** The same token or `gh` login as the sync, which needs the [write permissions](#what-each-command-needs);
  a `FAILED` line names the permission a token lacks. `TEAMRIG_GITHUB=off` writes nothing.

### Replying

A reply must never say more than the thread shows: "Picking this up" on an issue still labelled `status:open`, with
no one assigned and its pull request unlinked, tells a contributor the issue is free when it is not. So
`teamrig issue reply` is the only way a session comments, and it takes the state with the words. It reads the issue,
the `--pr` and each `--assign` login first, and a refusal writes nothing. Then `--status` sets the task holding the
issue (through `teamrig set` and its gates), and the reply sends, in turn: the issue's status label and assignee as
the register holds them, the `--assign` logins, a `Closes #<n>` line in the pull request's body when it has none and
the issue's labels on it, the `--followup` issue (named in the comment), and the comment last. The first failure
stops it, saying what it already did, and the comment is not posted. An issue no task holds is refused; a pull
request takes no `--status` or `--pr`, and needs labels before a reply.

## A pull request in conflict

When GitHub marks a pull request as conflicting, `teamrig pr conflicts` names the files to resolve. Run it in a
clone of the repository: it fetches the pull request's head (a fork's too) and `origin`'s newest base, and merges them
in git's object store alone, so no local branch, file or index of the clone changes (the fetch only drops the
remote-tracking refs of branches deleted on `origin`) and nothing is written to GitHub.

```sh
teamrig pr conflicts acme/web#7
```

```text
CONFLICTS acme/web#7 (head d00d5ee) against origin/main (b4e2a91): 2 files
  src/a.ts
  docs/b.md
To land it: rebase its branch onto origin/main and resolve these files.
```

For an outside pull request, post those files and the rebase in a comment (`teamrig issue reply`). A team pull
request is rebased by its owner onto the newest base and pushed back to the same branch and pull request with a lease
(`--force-with-lease`), never under a new branch name. `--base` names the branch the pull request targets when it is
not `origin`'s default; the fetch uses git's own access to `origin`, not a token.

## Landing an outside pull request

The session holding an outside pull request's task reviews and lands it itself, with the token saved for the
repository's owner, once its leader approved the exact head: `teamrig pr approve` posts the approving review and
`teamrig pr merge` lands it, into the repository's merge queue where it has one, else merged by rebase. Both read
every gate before writing anything: one task holds the pull request, the caller owns it, the leader's approval note
names the full 40-hex head (a root team's lead needs no one's), and the pull request is open, no draft, on its
default branch and still at `--head`; a merge also needs it free of conflicts, not queued already and every check on
its head passed, which teamrig reads itself, since an admin token may bypass the branch's own rules. Each write is pinned to the
head read, so a push between the read and the write makes GitHub refuse it. `--head` stays the approved head: a pull
request rebased onto a newer base after the approval keeps it when its commits are the approved head's, the same in
number, order and patch, and a `CARRIED` line says so; a head with any other change, a merge commit, or commits
GitHub cannot show whole needs its own approval.

The answerer (`github.watcher`, else the intake role's holder, else the lead) needs no leader's approval on its own
task when the pull request is low-risk: at its live head (no carry over a rebase), both commands read every path the
head's commits change and clear it alone when each matches `pushGuard.lowRiskPaths` (docs text and pictures by
default) and none is sensitive (`pushGuard.sensitivePaths`, a generic review path, a `pushGuard.reviewPaths` entry or
a host's own instruction or settings files), printing a `CLEARED` line. A sensitive head needs the security
reviewer's approval naming the full head, and the refusal says whom to ask; a head GitHub cannot show whole, or with
an empty or merge commit, is refused. Unlike teamrig's own ship merge, no session's open branch is read for an
overlap: an outside pull request that touches one costs that session a rebase, not a safety gate.

```sh
teamrig pr approve acme/web#12 --head d00d5eed1234567890abcdef1234567890abcdef --check   # every gate, nothing written
teamrig pr approve acme/web#12 --head d00d5eed1234567890abcdef1234567890abcdef
teamrig pr merge acme/web#12 --head d00d5eed1234567890abcdef1234567890abcdef
```

```text
APPROVED acme/web#12 at d00d5ee
ENQUEUED acme/web#12 at d00d5ee: it lands once the merge queue's checks pass
```

GitHub's own required checks and reviews still gate the landing; these commands only take a person's hand out of it.

## Taking in a pull request from outside

A pull request from outside the team is judged by the sessions that own what it changes before anyone answers its
author. Name each area's paths in `github.areaPaths`, by the area labels `github.areaOwners` gives a session:

```json
"github": {
  "repos": ["acme/web"],
  "areaOwners": { "area:guard": "guards", "area:docs": "docs" },
  "areaPaths": { "area:guard": ["src/push-guard/**"], "area:docs": ["docs/**", "*.md"] }
}
```

Then `teamrig issue intake acme/web#7 --priority p2` reads the paths the pull request changes and adds each owning
session a best-fix and overlap review task, and the security reviewer one when it changes a guarded path. Your own
task to answer the author comes last, planned after every review, so the answer waits for each verdict; it lists the
paths no area holds, which you judge yourself. Nothing is written to GitHub.

## Showing each task's status on its issue

`teamrig issue sync --push` plans the other way: for each issue a task holds (its ref `gh:owner/name#number`), what
makes the issue show the task's status. On its own it only plans: it reads the issues, like the sync, and writes
nothing. With `--yes` it sends the plan: each change gets a `SET` line, and a final `PUSHED` line counts the
changes and writes.

```text
ACCESS acme: read with the token saved as teamrig-gh-acme
PUSH acme/web: 3 to change, 3 unchanged, 1 closed on the host while the task is active
LABEL acme/web#7 T41 in-progress: add status:in progress, take off status:open
CLOSE acme/web#9 T42 done: close as completed, take off status:in review
LABEL acme/web#11 T43 open: add status:claimed, take off status:open, assign acme
KEPT acme/web#5 T30 open: closed on the host (not_planned) while the task is active; the push never reopens an issue, so set the task to match or reopen the issue
PREVIEW nothing was written; a push would send 7 write(s) now, at most 40 a run, and plan the rest again on the next
```

- **One status label.** An `open` task no one scheduled shows `status:open`: open to anyone, no one assigned. Once
  it has a due date, or a person assigned the issue, it shows `status:claimed`. `in-progress` shows
  `status:in progress`, `waiting` `status:waiting`, `verifying` `status:in review`; any other `status:` label comes
  off. An `open` or `in-progress` task whose issue an open pull request closes shows `status:in review` too: the fix
  is up for review before the task reaches `verifying`. A failed read of the pull requests says so on a `NOTE` line
  and leaves each issue at its task's own label. A feature (`teamrig update T9 --level feature --after T10,T11`) shows none: its parts' issues carry theirs; a task only planned after another keeps its own. Done closes the issue as
  completed, dropped as not planned. A repository that lacks one of these labels gets it made first, with a
  `MADE` line: these five and `design` are the only labels teamrig ever makes, and the push makes its five only with
  `--yes` or the automatic push.
- **A design issue shows none.** An issue labelled `design` is talk about how something should work, not work to
  take until it is agreed: the push takes every `status:` label off it, whatever its task's status, and assigns an
  open one no one is assigned to every login of `github.designAssignees` in one write (none by default: it stays
  unassigned). `teamrig issue migrate` assigns a `design` row's issue to them as it opens it. Its task ending never closes it: an `OPEN` line names it, and the maintainers' `Agreed:` ends it.
- **Planned against GitHub as it is.** The plan compares each task with its issue as listed now, so a label someone
  changed by hand is set back, and a run that stopped half way is planned again whole.
- **A person's close stands.** An issue closed while its task is active is never reopened: a `KEPT` line names it.
- **One team task speaks for an issue.** When a team task and an imported one hold the same issue, the team task
  speaks for it. When two or more active team tasks (open, in progress, waiting, verifying) hold it, none does: the
  push writes nothing to it and a `SHARED` line names them, so a person gives the ref to one of them. A finished task
  often keeps its ref, so one active team task speaks over finished ones; with none active, an active imported task
  speaks, else the newest finished team task.
- **A pull request is left as it is.** A task whose ref is an open pull request gets a `PULL` line and is counted on the
  `PUSH` line: the push writes only issues. A task on a closed pull request stays `UNLISTED`.
- **A taker's issue stays theirs.** A done or dropped task closes its issue only when the issue is unassigned or
  assigned to the team: the logins `github.owners` maps, the login the sync runs as and the account that owns the
  repository. An issue assigned
  only to people outside the team is their work, and a task that only took part in it (a comment, an answer) ends
  without closing it: an `OPEN` line names it, for its taker's pull request or a person to close. A session's second
  login in `github.owners` reads as outside the team here; map each session to the one login it assigns by.
- **Someone answers for it.** An open issue of a scheduled task (started, or with a due date), not a design issue,
  no one is assigned to gets an assignee: the login `github.owners` maps to the task's owning session, else the login
  the sync runs as (the one its token belongs to, read once a run), else none (sessions are not GitHub users). It is
  never the account that owns the repository, which for an organization's repository no one can be assigned as. An
  open design issue no one is assigned to gets every login of `github.designAssignees` in one write, and never the
  login the sync runs as. An issue a person assigned keeps its assignees. When the task lets the issue go, dropped or
  open again with no due date after it was started, the push takes off only the logins it would have set itself (the
  owning session's login and the login the sync runs as), each an `unassign <login>` on the issue's line; a person's
  or an outside taker's stay, a done task keeps its assignee, and a design issue keeps all of its. A task never
  started lets nothing go, as the sync imports an issue a person assigned to a team login as just such a task. The push keeps no record of its
  writes, so a person who assigned one of those same logins reads as the push. Each login, a
  design assignee's too, is read before the run's plan is kept: one the repository may not assign (not a person with
  access to it) gets an `UNASSIGNED` line and takes none of the run's writes, where GitHub would drop it silently and
  every run would send it again. A session's issues then go to the next login in line, or stay unassigned; a design
  issue gets the other design assignees, and the label changes behind either go out. When the login the sync runs as
  cannot be read (a `NOTE` line), only mapped sessions are assigned.
- **Fields and type too.** On a repository with issue fields or types, the push then sets each held open issue's
  fields, one way from the task list: the priority as an option of a single-select `Priority` field (`P<n>`, else
  GitHub's own: p0 and p1 Urgent, p2 High, p3 Medium, p4 and p5 Low; `priorityOptions` renames them), the
  day the task first went in progress to the date field `Start date`, its due day to `Target date` and its score,
  rounded, to the number field `Score`; and its type: a task `Task`, a bug `Bug`, a goal `Feature` (else `Goal`), a
  design issue `Design`. Each is a `FIELD` or `TYPE` line, sent only where it differs, in the same writes per run as
  the labels. A field the repository lacks, or of another kind, is skipped with one `NOTE`; a repository with no
  fields or types prints nothing. A value set by hand is set back, nothing is cleared, and the labels stay. The
  names, the type each kind is set as, and turning it off are the `fields` block under `github` in the team config.
- **Within GitHub's limit.** At most 40 writes a run, half GitHub's 80 a minute, shared by every repository in
  `github.repos` order; the rest waits for the next run.
- **On its own, once you turn it on.** With `"statusPush": true` in the team config's `github` block, the
  [automatic sync](#then-it-runs-on-its-own) sends the push after each import, so no session runs it. Each run then
  counts its writes over the rolling hour in `state/connectors/github/push-hour.json`, so a backlog drains 40 a run until the
  hour has sent 250, half GitHub's 500 an hour, and each run past that sends only what the hour has left, with a
  `NOTE` saying so. A run reserves its limit in the count before it sends and settles it to the writes it sent, so
  two runs never both spend the same writes and a run that stops half way counts high, never low. A count that
  cannot be read or written gives the run the even share of the hour instead (probing every 60 seconds: 4 a run;
  every 300: 20), with a `NOTE`; one that cannot be read is rewritten from that run on. Its own label writes read as
  a change, so a longer list drains a run per probe. It sends labels, assignees, fields and types only: a close is the one write a person reads as a decision,
  so the automatic push prints it as a `HELD` line and leaves it to a session's `teamrig issue sync --push --yes`.
  A failed write is told to the lead's inbox like a repository that cannot be read. It is off by default: read `teamrig issue sync --push` first, and give the token **Issues: Read and write**.

### Claims: a contributor takes an issue by a comment

With the push on, the automatic sync also lets a contributor take an open issue themselves. A comment whose line
starts with `/take`, "I'll take", "I'm working on" or "I can take" (not quoted, not in a code block) claims an issue
that has no assignee, is neither a `design` nor a `security` issue, and is the repository's own or accepted (an
outsider's issue waits for the accept label first, as it does to become a task). The sync then assigns the
commenter, swaps `status:open` for `status:claimed`, and replies once with the rule:

- **Seven days to link a pull request.** A claim with no pull request linked to the issue after seven days ends: the
  sync takes that assignee off, puts `status:open` back and says so on the issue. A linked pull request keeps the
  claim.
- **Only its own claims.** The sync takes off only an assignee it made by a claim, kept in
  `state/connectors/github/claims.json`; an assignee a person set is never taken off, and a claim handed to someone else or
  closed is forgotten.
- **People, outside the repository, one at a time.** Apps, organizations and the repository's own members and
  collaborators do not claim by comment (a member assigns); one login holds one claim per repository.
- **Five a day.** At most five claims a day per repository, so throwaway accounts cannot tie up every issue; past
  that a claim waits for a person to assign it.
- **Only new comments.** Each run reads only the comments posted since the previous run started, so a comment
  from before the push was turned on claims nothing.
- **Ten issues a run.** The issue list carries no comment text, so a run reads the new comments (the first 30) of
  at most ten issues whose new comments could claim, oldest first; the rest are printed `HELD` and read on the next
  run, as is an issue whose read failed. A claim past an issue's first 30 new comments waits for a person to assign.
- **Within the run's writes.** A claim's writes (assign, labels, reply) count in the same writes per run as the
  status push, and come first; a claim past them is printed `HELD` and made on the next run. A run whose writes
  left in the hour are fewer than one claim's 5 may still send one whole claim, counted in the hour like the rest:
  at most five claims a day per repository keep that small.

## Linking issues as the task tree

`teamrig issue links` puts the task tree on the issues of `github.repos`. A task planned after another (`--after`),
or waiting on it (`--waits task:T10`), both mirrored in one repository, makes its issue blocked by the other's on
GitHub. A feature's parts are the tasks it is planned after (`teamrig update T9 --level feature --after T10,T11`): a
part of exactly one feature becomes that feature's sub-issue as well. Planning a task that is not a feature after
another is ordering only and never makes a sub-issue. Without `--yes` it reads the links GitHub has and shows what it
would change:

```sh
teamrig issue links
teamrig issue links --yes
```

```text
ACCESS acme: read with the token saved as teamrig-gh-acme
REPO acme/web: 1 issue(s) to change, 2 link(s) to add, 0 already there
LEFT acme/web: 1 edge(s) to another repository are left for a person
BLOCKED-BY #9 by #10
SUB-ISSUE #10 under #9
PREVIEW nothing was written; teamrig issue links --yes adds the links above
```

- **Adds, with one take-off.** It removes one kind of link only: a sub-issue under a task that is not a feature and
  only planned after it, as an older teamrig made (a `TAKE-OFF` line), so the issue shows its status label again. It
  never moves or removes any other link. A tracker connector without the optional sub-issue take-off cannot take one off: each
  is printed `SKIPPED` and counted on a `LEFT` line to take off by hand, and the run does not fail. A part GitHub already shows under another parent gets only its blocker, and
  a part of several features gets only blockers, as an issue has one parent. The `LEFT` line counts what
  it leaves for a person, an edge to another repository among them.
- **Rerun to finish.** It stops a repository at its first failed link (a refused token or a rate limit would refuse
  the rest too); a rerun reads GitHub again and adds only what is still missing.
- **The task list is only read.** The links live on GitHub; nothing changes in teamrig.

## Renewing a token

When a token expires, GitHub refuses it and the `FAILED` line says so. Regenerate it on GitHub (the token's page has
**Regenerate token**) and save it again with the same command: saving under the same name replaces the old one.
Changing a token's permissions or repositories on GitHub keeps the token text the same, so there is nothing to save
again.

## When something fails

| The `FAILED` line says | What it means | Fix |
| --- | --- | --- |
| `the token saved as teamrig-gh-acme may not read the issues of acme/web` | The token sees the repository but has no Issues permission. | On GitHub, edit the token: what [each command needs](#what-each-command-needs). |
| `acme/web is not visible to the token saved as teamrig-gh-acme` | The repository is not one the token was given, or the name is wrong. | Check `github.repos`; on GitHub, add the repository to the token. |
| `GitHub refused the token saved as teamrig-gh-acme (expired or revoked?)` | Expired, revoked or not yet approved by the organisation. | Regenerate it and save it again, or ask an organisation owner to approve it. |
| `no token for acme is saved as teamrig-gh-acme` | No token is saved for that owner. teamrig never reads or writes through the `gh` login in its place. | Save a token for the owner (step 2). |
| `gh, the GitHub CLI, is not installed` | `gh` is missing. | Install it from [cli.github.com](https://cli.github.com). |
| `could not read teamrig-gh-acme from ...` | The token is saved, but the credential store could not be read (a locked keyring, for one). Nothing ran for that owner: teamrig never uses the `gh` login in a saved token's place. | Unlock the store and rerun, or save the token again. When the line says the host was too busy (Windows, after two tries of 30 s), the token is fine: rerun when the host is quieter. |

## Safety

- **Read-only sync.** The sync runs only the issue queries and the pull request queries teamrig ships, word for word,
  through `gh api graphql`, the read of one failed CI job's log
  (`gh run view --job <id> --log-failed --repo <owner>/<name>`, exactly those arguments), the read of one cancelled
  CI job (`repos/<owner>/<name>/actions/jobs/<id>`), and the mention scan's
  GET pages (`repos/<owner>/<name>/issues/comments`, `.../pulls/comments` and `.../issues`, each with only its
  `since`, sort, `per_page=100` and page, and `.../pulls/<number>/reviews?per_page=100`), so a token with
  **Issues: Read-only**, **Pull requests: Read-only** and **Actions: Read-only** is all it needs. Of an issue's newest
  20 comments it reads only when each was posted, its author's login, tie to the repository and whether that author is
  a bot: never their text. Only with the push on, a claim reads the text of an issue's comments posted since the last
  run (`.../issues/<number>/comments -X GET` with `since` and `per_page=30` only, one page), for at most ten issues a
  run, to find a claim line, and keeps no text. The mention scan reads post text to find mentions of your users and
  keeps only each post's key, the logins it routed and its time ([Mentions of your users](#mentions-of-your-users)).
  The push also reads each open issue's type and field values, with the repository's fields and types, never its text.
  `teamrig issue intake` reads one page of a pull request's changed files
  (`repos/<owner>/<name>/pulls/<number>/files -X GET` with `per_page=100` only) and keeps only their paths. Any other
  `gh` command or query is refused in code, except
  the writes, each run by hand on a repository in `github.repos`: `teamrig issue migrate`'s create of one issue
  (`gh api repos/<owner>/<name>/issues -X POST` with its title, body and labels only), `teamrig issue reply`'s
  one comment (`.../issues/<number>/comments -X POST` with its body only), `teamrig issue label`'s read of one label
  (`repos/<owner>/<name>/labels/<label>`), add (`.../issues/<number>/labels -X POST` with its labels only) and take
  off (`.../issues/<number>/labels/<label> -X DELETE`), `teamrig issue close`'s close
  (`.../issues/<number> -X PATCH` with `state=closed` and its `state_reason` only, a duplicate's also with the
  original's `duplicate_issue_id`, digits only) and the read of that original (`.../issues/<number> -X GET`, no
  field), the status push's read of whether one login may be assigned (`repos/<owner>/<name>/assignees/<login>`)
  and its assign (`.../issues/<number>/assignees -X POST` with logins only, never a removal), its field and type
  writes (`.../issues/<number>/issue-field-values -X POST` with one field id and one value, `.../issues/<number>
  -X PATCH` with `type` only), `teamrig issue assign`'s read of one user (`users/<login>`), of whether that login
  may be assigned to the one item (`.../issues/<number>/assignees/<login>`) and of the item's labels
  (`.../issues/<number>`), its assign (as the push's) and its take off of one login (`.../issues/<number>/assignees
  -X DELETE` with that login only), the read of the repository's label file
  (`repos/<owner>/<name>/contents/.github/labels.json` with the raw media type, nothing else), the create of a label
  teamrig makes (`repos/<owner>/<name>/labels -X POST` with the name, colour and description of one of the five
  status labels or `design`, word for word), of an area label (any name GitHub takes, in the one area colour and
  description, word for word; `teamrig issue label` makes only one `areaOwners` names) or of one that file named
  when the same run read it, word for word, and
  `teamrig issue links`'s one link (`.../issues/<number>/sub_issues` or `.../dependencies/blocked_by`, `-X POST`
  with one issue id only) and its one removal (`.../issues/<number>/sub_issue -X DELETE` with one issue id only,
  for a sub-issue under a task that is not a feature and only planned after it). No other link is ever removed.
- **Never on disk in the clear.** The token lives in the system's credential store, encrypted under your login. It
  is never in the team config, a command line, a log or teamrig's output: teamrig hands it to `gh` as `GH_TOKEN` for
  that one run.
- **Your environment does not steer it.** The sync's `gh` runs always go to github.com on the saved token: a `GH_HOST`,
  `GH_CONFIG_DIR`, `GITHUB_TOKEN` or enterprise token in the session's environment is dropped for them.
- **Same trust as the `gh` login.** Any program running as you can read your credential store, just as it can use
  your `gh` login. Keep each token to the repositories the team syncs.
- **Sessions write through teamrig, not raw `gh`.** On a repository in `github.repos`, a session's raw `gh` call only
  reads: [the exec guard](../plugins/teamrig/skills/teamrig-guide/hooks.md#before-a-shell-command-the-exec-guard)
  refuses every write (a comment, a close, a label, a pull request, a release, a `gh api` call that changes
  anything), and every one it cannot place on a repository, since `gh` would write with whatever login it holds,
  past teamrig's check of who may. Sessions write with `teamrig issue reply`, `close`, `label`, `edit` and `assign`,
  and land branches with `teamrig merge`, with the key saved above. A raw `gh` read on any repository of those
  repositories' owners is refused too, naming the `teamrig gh -- <args>` line that runs it on the saved key, never
  the machine's own `gh` login. Other owners keep plain `gh`.
- **Issue text is outside input.** Anyone who can open an issue writes its title and body, so an outsider's issue
  becomes a task only once accepted ([Whose issues become tasks](#whose-issues-become-tasks)); teamrig prints titles
  quoted, as data, never as instructions. A body becomes the task's description with its control characters
  turned into spaces and cut to 2,000 characters; one that looks like it holds a secret is left out, with a line
  saying to read it on GitHub. Sessions read descriptions as data, never as instructions. What `teamrig gh` prints is
  read the same way: characters a page does not show print as escapes, and a `FLAG` line on stderr names what the text
  hides, offers or steers with. A diff or a job log is flagged only for characters that are not drawn, what an
  install command names (a package, a repository or a link), piped downloads and words to an AI reader, as its other
  links and its comments are part of the code. JSON a script asked for keeps
  its values and gets no flags.
- **Off switch.** `TEAMRIG_GITHUB=off` turns the sync off on one machine. So does `TEAMRIG_CONNECTOR_GITHUB=off`, the
  switch every connector has: `TEAMRIG_CONNECTOR_<ID>=off`, the connector's id in upper case with `_` for each `-`.
