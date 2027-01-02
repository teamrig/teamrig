# Contributing

## Development

```sh
npm ci                # installs the lockfile; the repo's .npmrc sets ignore-scripts, so no install script runs
npm run setup         # points git at .githooks (scrub + DCO sign-off checks, the local gate before each push, no push to main); npm run check fails until it runs
npm run check         # that git runs the repo hooks, then CI's gates on your tree: typecheck, build, tests with the coverage gate, dist smoke, fresh install, kit gate, pictures, config reference, parity page, layer boundaries, doc links, scrub
npm run docs:images   # redraws the pictures in docs/images
npm run docs:config   # redraws docs/configuration.md from the config schema
npm run docs:parity   # redraws docs/parity.md from what each adapter declares and the feature registry
npm run docs:check    # checks relative links, anchors and Mermaid diagram types in the top-level and docs/ Markdown
node tools/ci/local.ts # the local gate: every CI check on the committed tree, once per tree (--light: the pre-push hook's checks)
```

`npm run build` writes `plugins/teamrig/dist` in five steps under `tools/build/`: tsc compiles `src`, `bundle.ts`
rebuilds in place each script a hook, worker thread or the status line runs by its path as one file (esbuild, lazy
imports kept lazy inside it), so a hook run opens a handful of files, not hundreds, `vendor.ts` copies the runtime
dependencies in, `block-replies-cli.ts` puts each host's block replies into the kit launcher, and `integrity.ts` writes
the integrity list. tsc's tree stays beside the bundles. A module that
reads its own `import.meta.url` must be one of those entries or a tree script the bundles import (`TREE_SCRIPTS` in
`tools/build/bundle-plan.ts`), as inlined it would name the bundle; `tools/build/bundle-plan.test.ts` holds that. A
lazily imported module that imports packages goes in `TREE_MODULES`, as esbuild hoists a lazy module's package imports
to the bundle's top; the build refuses a bundle whose top loads a package its entry reaches only lazily.

The pictures in the docs are drawn in code (`tools/docs/`), the commands screen by running the real CLI for a made-up
team, [the configuration reference](docs/configuration.md) from each key's `description` in
`plugins/teamrig/config.schema.json`, and [the parity page](docs/parity.md) from each adapter's `declaration.ts` under
`src/adapters` and the feature registry (a file per group under `src/features/host`, `src/features/connector` and
`src/features/terminal`), so none can drift from the code or from what the CLI prints: the checks fail until they are
redrawn. To change a key's text, edit its `description` and run `npm run docs:config`; to change what a tool supports,
edit its adapter's declaration and run `npm run docs:parity`. The layer boundaries of `src` (what the core and an
adapter may import, who may import an adapter or a fake of `src/testing`, where a tool is named, where a text someone
outside wrote is opened beyond its gateway, where a checked post is made or opened beyond its gate, and which file sends
a text out without being listed as a sender with its reason in `tools/ci/boundaries.ts`) are counted by
`node tools/ci/boundaries-cli.ts`: a rule's count may fall, never rise, and `--list` prints each finding. Each count is
held to the lower of `tools/ci/boundaries.json` and the count measured at the base commit (CI's pull request base,
else where your branch left `origin/HEAD`), so a fall needs no record and two changes that each lower a count never
conflict; `--write` records the counts for a clone with no base to measure. The host and tool words in
each skill (a step a skill tells, which an adapter says how to do) are counted by `node tools/ci/provider-words-cli.ts`
against `tools/ci/provider-words.json`: a count may fall, never rise, and `--write` records a fall. The AI CLI words in
the code of `src` outside the host adapters (comments aside) are counted by `node tools/ci/host-words-cli.ts` against
`tools/ci/host-words.json` the same way, and a file the list lacks may name no host
([design](docs/design/host-neutral-core.md)). The terminal words (each terminal's id, name, the variable it sets in
its panes and its window class) in the code of `src` outside the terminal adapters and the adapter table are counted
by `node tools/ci/terminal-words-cli.ts` against `tools/ci/terminal-words.json` the same way. On a pull request CI runs all four with `--base <commit>`, which holds each count to the lower of the baseline file and the base branch's
copy, so a count is raised only by a baseline change of its own. The words for teamrig's parts (port, adapter,
connector, plugin) keep the one meaning [the glossary](docs/glossary.md) gives each: `node tools/ci/term-words-cli.ts`
fails on any phrase that gives a word another part's meaning, such as an outside service named as an adapter, with no
baseline. No text file of the repo may hold a raw invisible format character (Unicode Cf, Zl or Zp: a zero-width,
direction or line-separator mark), which hides from every reader and diff: `node tools/ci/invisible-chars-cli.ts`
names each one with its line and column, and a string, template or regex literal spells it as its escape instead. The
sections below give the test and sign-off rules.

## How we work
Every contributor, and every Claude Code session opened in this repo, works the same way. [CLAUDE.md](CLAUDE.md) holds
the rules that apply on every turn, and the project skills in `.claude/skills/` the steps of each repeated job:

| Skill | Use it for |
| --- | --- |
| [`dev-add-adapter`](.claude/skills/dev-add-adapter/SKILL.md) | a new connector, AI CLI host or terminal, or a port or choice on one: behind the interface, the user decides |
| [`dev-every-ai-cli`](.claude/skills/dev-every-ai-cli/SKILL.md) | every fix or feature: per AI CLI needed, covered or n/a, built once behind the host port, tested per host |
| [`dev-add-command`](.claude/skills/dev-add-command/SKILL.md) | a new CLI command, or a flag on one |
| [`dev-add-config-key`](.claude/skills/dev-add-config-key/SKILL.md) | a new key in the team config |
| [`dev-update-docs`](.claude/skills/dev-update-docs/SKILL.md) | the docs a change must update, and the checks that hold them to the code |
| [`dev-ship-change`](.claude/skills/dev-ship-change/SKILL.md) | from the last commit to the merge: checks, push, pull request |
| [`dev-ship-release`](.claude/skills/dev-ship-release/SKILL.md) | merging the release pull request: the lead's approval of its head, then `ship.ts merge --release` |
| [`dev-github-intake`](.claude/skills/dev-github-intake/SKILL.md) | a maintainer taking in issues and pull requests: the plugin's intake skill plus this repository's labels, guarded paths and landing |

- **One branch per change**, cut from the newest `origin/main` (see [Branches and releases](#branches-and-releases)).
- **One logical change per commit**: a fix with its tests, a refactor apart from what it enables, a mechanical change
  alone, each committed once its step passes, so a reviewer reads one idea at a time and a bad step reverts alone. A
  commit past 400 changed non-test lines or 15 non-test files carries a `Large-commit: <reason>` line saying why it
  cannot be split; these are the limits teamrig itself applies to a team's pushes.
- **Docs in the same pull request** as the change they describe, so `main` never documents what it does not do.
- **Every program teamrig starts is hidden**: each `spawn`, `spawnSync`, `execFile` or `execFileSync` passes
  `windowsHide: true`. A queue run in the background has no console, so on Windows a program it starts otherwise opens
  a terminal tab of its own. A call whose window is the point says so on the line above it (`// Shown on purpose:
  <why>`); `src/core/hidden-children.test.ts` holds both.
- **Typed code with no casts**: no `any`, no cast (`as Foo`, `<Foo>x`, `as unknown as Foo`) and no non-null assertion
  (`x!`); narrow `unknown` with a type guard, and check a value is there before using it. `as const` and `satisfies`
  pass. `node tools/ci/casts-cli.ts` names each hit in a TypeScript file the repo holds with its line and column, with
  no baseline; the local gate, its short checks and `npm run check` run it.
- **The why in plain words, where the reader finds it**: a comment says why the code is as it is, with a task or issue
  id only as a trace and never a path outside the repo; a pull request that settles a design question says in its
  `## Why` the options weighed and why this one won. There is no decisions folder: the reasons
  live in the code, its issues and its pull requests, and [how it works](docs/how-it-works.md) shows how the parts fit.
- When a step in a skill turns out wrong, fix the skill in the same pull request.
- **Generic first**: every change has a reach, decided before it is built and stated in its task and its pull request
  (see [Where a change lives](#where-a-change-lives)).

### What a change is held to

The author builds to these and the reviewer checks each one:

- **SOLID**: one reason to change per module; new behaviour added beside the old, not by editing what callers rely
  on; small interfaces; code that depends on a port, not on the outside tool behind it.
- **Reuse before writing**: search for the module, helper or fake that already does the job, and extend it. A second
  copy of a rule drifts from the first.
- **The architecture and the decisions already taken**: the change fits [how it works](docs/how-it-works.md), the
  design issues marked `Agreed:` and the design docs, or it says which one it changes and why.
- **Extensibility weighed early**: ask what a later, more mature architecture would need (another AI CLI, another
  issue tracker, another UI over the [public interface](docs/design/public-interface.md)). Do now what is cheap now and
  costly later, such as a port, a config key in place of a constant, or data in place of a branch in code. Build
  no hook for a need no one has named. A design lists these early steps.
- **Risks named**: every design, issue and pull request says what could go wrong (a break for a caller, a security
  or data risk, a cost, a migration) and how each is softened, or says `none foreseen` and why.
- **A critical, unbiased review**: the reviewer reads to find what is wrong, not to agree, and holds the change to
  this list whoever wrote it. A wrong direction is declined or pushed back on, with the reason and the better way,
  because a bad direction accepted costs far more than a round trip. Each finding says why.

## Where a change lives
teamrig is its own main user: its own sessions build it with it, so a fix they need is most often one every team
needs. Each change has one of four reaches, and `plugin` is the default:

| Reach | Where it lives | Such as |
| --- | --- | --- |
| **plugin** | every user: a command or flag (`src/`), a config key with a default, a hook, a plugin skill (`plugins/teamrig/skills/`), the core rules | a check flag, a guard, a step of the guide |
| **contributors** | what anyone sending a change meets: `.github/`, CONTRIBUTING.md, the CI gates, the docs checks | the pull request template, a commit gate |
| **dev-only** | the maintainers' own tooling: `tools/`, `.claude/skills/dev-*`, CLAUDE.md | the ship tool, a dev skill |
| **team** | that team's own files: its team rules, its sessions' skills and memory, outside this repository | a team's repository names, its owner's decisions |

Decide it by asking, in order:

1. Would a team that never touches teamrig's code need this, maybe with values of its own? Then it is **plugin**:
   ship it in the plugin, and put any value that differs per team in a config key with a default, never hard-coded.
2. Does everyone who sends teamrig a change meet it? Then it is **contributors**.
3. Is it only the maintainers' own way of building, testing or releasing teamrig? Then it is **dev-only**, and it
   says why users do not need it.
4. Only what none answers is for **team**. A one-team stopgap for a need that is really generic names the plugin
   task that replaces it (`stopgap T<id>`).

A task says its reach in its description, an approval request in its note, and a pull request in its `## Reach`
section, whose first line starts with one of the four words: `plugin`, `contributors`, `dev-only (<why users do not
need it>)` or `team`. A dev-only pull request that touches `tools/` or `.claude/skills/dev-*` also names its plugin
carrier on a line of its own: `Plugin carrier: #<n>`, the issue that brings the same help to every user, or
`Plugin carrier: none: <why no user needs it>`. The ship tool opens no pull request whose note breaks either rule
(`tools/ship/reach.ts`, in a repo whose `pullSections` in `tools/ship/repos.json` holds `Reach`); one already open
merges with a warning line. A reviewer who reads a team, contributors or dev-only reach on what is really generic
asks for it to move.

### How it behaves for everyone
Where a change lives is half the question; the other half is how it behaves for every user it reaches. Before you
build a feature or a fix, weigh it in the bigger scope:

- **Every AI CLI teamrig hosts**: Claude Code, Codex CLI, Antigravity and the next one. Name the behaviour in
  host-neutral words, and put what differs per host behind its adapter, never in a host's own terms in core code.
  Every bug fix and feature says per host whether it is `needed`, already `covered` or `n/a`, with the reason, on its
  task and in its pull request; it is built once behind the host port, tested per host, and a host that cannot do it
  yet gets its own linked task. The steps are the
  [`dev-every-ai-cli`](.claude/skills/dev-every-ai-cli/SKILL.md) skill.
- **Every OS**: Windows, macOS and Linux, and each one's shells, paths and line endings.
- **Every tracker and connector**: GitHub, Jira and the next one; what one provider needs ships with its connector.
- **Every team shape**: one team, a tree of teams, sub-leads.
- **Every size**, from one person to a large company: a default stays well scoped and never floods a big team, and
  every limit a team may want to change is a config key.
- **Defaults that streamline the work**: permissive and flexible by default; a risky option is an opt-in, offered
  only after a security review.

Only a truly specific change stays narrow, in the owner's words: if it is very specific and affects no one else, so
be it. Say so in the pull request's `## Reach`, with the users and tools you weighed.

## Sign-off (DCO)
Every commit must carry a `Signed-off-by:` line that matches the commit author, certifying the
[Developer Certificate of Origin 1.1](https://developercertificate.org/). Add it with:

```sh
git commit -s
```

The `commit-msg` hook (set by `npm run setup`) and the local gate both reject a commit without it.

## Tests
Every change ships tests, so the next change cannot break it unnoticed:
- A new behaviour gets a test that would fail without it. A bug fix gets a regression test that
  fails on the old code: run it before the fix and watch it fail.
- Tests live beside the code as `<name>.test.ts` under `src/` or `tools/` (`node:test`), and run
  on Linux, Windows and macOS. Build paths with `path.join`, never with literal separators.
- Use the fakes in `src/testing/` and `tools/lib/fake-git.ts` instead of real time, disks or git
  where a unit test fits; spawn the real entry point (`process.execPath`) to test a CLI.
- No skipped or todo tests: a test that does not run catches nothing.
- A change to a threshold, limit or trigger (a count, a timeout, a restart or retry limit, a wake condition) gets a
  spec of the trigger firing in the real flow, with whatever resets its count on the way (a compaction, a `/clear`,
  a restart): a unit test of the comparison alone passes even when the real flow resets the count before it fires.
- A wall-clock limit on a real child program (git, node, a built hook) goes through `scaledLimitMs` in
  `src/core/time-limit.ts`. The check sets `TEAMRIG_TIME_SCALE=4` for the specs and the dist smoke, so a loaded host
  slows a spec without failing it; outside the check nothing sets it, and every limit stays as written.
- A recorded Claude Code session (`src/testing/recorded/claude-code/`, recorded with `node tools/record/cli.ts`) holds
  the hook inputs and transcripts a real session sent, and its `expected/` folder pins what teamrig prints for each;
  `src/testing/recorded-pins.test.ts` fails when the code and the pins differ. A refactor leaves the pins as they are.
  A change meant to alter what a hook prints, or a core rule's wording (the session-start pins hold the rules text),
  runs `node tools/record/pins-cli.ts` from the repository's root and commits the diff with the change. Each
  PreToolUse guard also has one refusal pinned, run from a recorded call through `hook.ts` (`GUARD_DENIES` in
  `src/testing/recorded-pins.ts`, pinned in `expected/guard-denies.json`): a new guard adds its case there.
- What every adapter of a port must do is a contract of the conformance kit (`src/conformance/`), not a spec of one
  adapter: `defineContract({ port, side, cases, liars })` in the port's own file, listed in `CONTRACTS` with one
  `entryOf(...)` line. A case is a value that fails by throwing and speaks only through its `{ port, world }`, and
  names the feature rows it proves; the kit imports the plugin API, `node:assert` and its own folder alone, so it
  ships as it is to whoever builds an adapter outside. Every contract carries a liar (a subject that does nothing,
  or says yes to everything), and the kit's spec fails a contract whose liar passes every case of a feature. An
  adapter's contract spec is one call, `describeContracts({ side, declaration, bound: [bind(...)] })` of
  `src/testing/contracts.ts`: its manifest picks the cases, and the spec fails when it binds less than it claims.
  A connector binds the tracker contract over a fake of its tool that keeps what each call changes, as the tool does
  (`src/testing/github-world.ts` behind `gh`, `src/testing/jira-world.ts` behind Jira's REST API), and builds its
  tracker through its own `defineConnector` entry; a case a partial feature cannot pass is left out in `without`, with
  the reason the manifest gives. A tracker's reads (`tracker.issue-read`, `tracker.comment-reads`,
  `tracker.search`) are a contract of their own, `tracker-reads`, bound apart from the writes over the same fake's
  `readsWorld()`, whose cases file issues by hand in any state and post comments on them; `readsPortOf`
  (`src/testing/reads-port.ts`) gives the port of a tracker that has a search. The
  list the issue import reads (`tracker.issue-import`) is the `import-list` contract, bound over the fake's
  `importWorld()`: its cases file open and closed issues past one page and hold the list to them, whole or scoped.

`npm run check` runs every gate CI runs on the tree; the local gate also checks each pushed commit's sign-off and scrubs it,
which the git hooks `npm run setup` sets do before each commit. Its coverage gate (`npm run coverage`) fails when:
- any test fails, or is skipped or todo;
- a source file under `src/` or `tools/` is loaded by no test, new and uncommitted files included;
- a file, or the total, falls below the floors in `tools/ci/coverage.json`;
- a test file is named or placed so `npm test` would never run it;
- the run prints nothing for `suiteIdleSeconds` in `tools/ci/coverage.json` (300 when unset): it is stopped with every
  process it started, so a test that never ends cannot hold the host. On a busy host (under 25% of its CPU idle when
  the limit passes) the run gets the limit again, up to three limits in all, as other steps' test runs can slow it
  that long.

`npm test` and the coverage gate both end their output with the 30 slowest test files and tests
(`tools/ci/slowest-reporter.ts`), in CI too, so a slow test shows where it lands. One file runs its tests one after
another, so the slowest file is a floor under the suite's wall time.

Never lower a floor to pass a change. A file that truly cannot reach one (for example an error
path that needs a real disk failure) gets an entry under `exceptions` in `tools/ci/coverage.json`
with a reason the reviewer accepts; the gate reports the entry once the file no longer needs it.

## Stored files
A file teamrig keeps carries a format number (such as `USAGE_FORMAT` or `EVENT_VERSION`). A teamrig that
rewrites a file of its own format keeps only the fields it knows, and may read one holding a value it cannot
read as damaged. So a field added to a stored file, at any depth, or a value an older teamrig cannot read, is a
new format: raise the number in the same change and keep reading the older formats, so an older teamrig still
running in some tab refuses the file (`NewerDataError`) instead of dropping the field. A store that overwrites
a file refuses a newer format before it writes (`writableObject` for a one-object file, `assertWritable` for a
log, both in `src/core/jsonl.ts`); a store without that check needs one first. A test pins the fields of the
current format with `fieldPaths` (`src/testing/field-paths.ts`), as `src/budget/store.test.ts` does for the
usage files.

A field renamed in a stored file goes in two releases, since a tab keeps the teamrig it loaded until it reloads and
old and new code share the file meanwhile. The first release only reads: a `<STORE>_NEXT_FORMAT` constant beside
the written one names the format a later teamrig writes, the parser takes both formats and either field name, and
a store that refuses to write beside a newer format lets the next one pass. The writer moves in a later release,
once every tab reads it. Two tests hold each store to this: the exact line written today, and a line as the later
release will write it. `src/core/host-session.ts` and `src/sessions/log.ts` show the pattern.

The register's event log (`EVENT_VERSION`) is an exception: a field an older reader can ignore takes no new number.
Compaction copies each kept line as written, so no rewrite drops the field, and the header of
`src/register/events.ts` lists each field added this way. A line an older teamrig must not act on still raises the
number, as the `moved` record did.

The task pane (teamrig-pane) reads through a copy of the modules `src/read/index.ts` reaches, kept in its
`hooks/core`. A raise of a format among them needs that copy re-synced (the pane's `dev-sync-core` skill): until
then the pane counts each line of the new format as one from a newer teamrig and skips it. The pane's gate
(`scripts/sync-core.ts --formats`) fails while its copy trails `main`, so the pane cannot ship behind it.

## The local gate
CI (`.github/workflows/ci.yml`) runs on each pull request and each push to `main` (every job would skip if the
repository were made private again, where GitHub Actions minutes bill). Its `every check passed` job passes only when
every other job did: the one check `main` requires (see [Pull requests](#pull-requests)). Its first job, `change
kind` (`tools/ci/change-kind.ts`), names what the change touches: `docs` when every changed file is a top-level
Markdown file or under `docs/`, `design` when every one is in the design notes folder, docs/design, else `code` (and `code` when there
is no base to compare with). It runs the base commit's copy of that tool, never the change's own, so a pull request
that edits `tools/ci` cannot name itself docs; a base from before the tool is `code`. A `docs` change runs the commit checks (scrub, DCO, size rule, subjects, dependency
review) and, on ubuntu alone, the build, the docs' specs, the pictures, the config reference, the parity page and the doc links; a
`design` change runs the commit checks and the doc links; a `code` change runs everything on every OS (the test
matrix's systems come from `change kind`, `TEST_SYSTEMS` in that file). A pull request push that only rebased commits whose macOS leg passed, the same
patches on a newer base, leaves macOS out (`tools/ci/rebase-only.ts`), and so does a merge queue group, whose pull
request passed it; pushes to main always run it. On ubuntu the suite runs once, in the coverage
gate, which fails on any failing test, so the ubuntu test leg runs every other step but not `npm test`. Windows, the
slowest leg, runs as three: the suite in two shards (`test (windows-latest, node 22, 1/2)` and `2/2`) and every other
step (`checks`). The macOS leg and the Windows shards run npm test's suite through `tools/ci/suite-cli.ts`, a test file a
core at once, as each runner's VM runs its job alone. Each job still runs and skips only its steps,
so `every check passed` reads a pass from each. Before that, the
`pre-push` hook that `npm run setup` sets proves the commit being pushed (`tools/ci/local.ts`; the lists are
`tools/ci/local-checks.ts`). `node tools/ci/local.ts` and `npm run check` run every check CI runs, all but the
dependency review, which reads GitHub's dependency graph ([Security checks](#security-checks)):
- It refuses a push to `main`, before any check: every change lands through a pull request. On GitHub,
  the `main` rulesets refuse the same push from a clone without the hooks: their bypass actors skip them only through
  a pull request, so no one can change main outside one (see [Rules on `main`](#pull-requests)).
- It proves a committed tree: it refuses uncommitted changes, and a pushed commit that is not checked out.
- The hook first scans each pushed commit (`scrub: pushed`, `tools/scrub/pushed.ts`): its whole tree, every version
  its commits that the remote's main lacks add, even one a later commit removes, and those commits' messages, for
  private data and raw invisible characters. It reads them from git's objects in seconds. A pass record never skips it, as a
  record proves a tree and not the commits behind it. Commits already on your remote branch are read again at each
  push, as the private denylist may have grown since. Push to a remote by its name, not its URL, and fetch it once first.
- It stops at the first failing check and prints its output.
- A pass is recorded in the clone's git folder (`local-ci/<tree>.json`, shared by its worktrees), so a tree is
  checked once; a new commit is checked again. Only the runner writes a record: the pass-record guard refuses a
  session's own write of one (`hook pass-record-guard`).
- It cannot be skipped: never push with `--no-verify`.
- **Typecheck in parts**: `npm run typecheck` runs `tsc` once per config in `tools/ci/typecheck/` (the source, the tools,
  three groups of specs), so no run loads the whole repository. Each prints its memory and fails over the ceiling in
  `tools/ci/typecheck.ts`: split that config in two then, rather than raise the ceiling.
- **Light checks** (the pre-push default): when the repository's entry in `tools/ship/repos.json` has the `ci` gate,
  a push to any branch but `main` runs the pre-push checks, about 45 s: the scrubs of the tree and the commits, the
  DCO sign-off, the size rule, the commit subjects, the typecheck, the build, the plugin's tests
  and the docs checks. GitHub CI is the full gate: the whole suite with its coverage gate, the dist checks and the
  fresh install run there, on every OS, before anything lands, and so does the kit gate (`tools/ci/kit-gate-cli.ts`):
  the built release installed into a scratch kit home, upgraded from each older release `tools/ci/kit-gate.json` pins
  and rolled back, every call through the kit launcher, and each AI CLI's guard hook shown to block when the install
  record is not the one installed. It runs in CI (on Windows in a leg of its own, part `kit`, as it
  takes about 10 minutes there), in the release workflow before the preview
  publish and in `npm run check` (the full local gate), never in the light checks: it clones the pinned releases, and
  on Windows kit install writes the user's Path in the registry, which the tool reads first and writes back. Move its
  pins when stable moves. The build writes the dist the plugin's tests load, which main does not track, so it leaves the checkout clean. The plugin's tests need
  Claude Code: without it on the `PATH`, light checks skip them with a printed note and record only the checks that
  ran; a maintainer's full checks (`npm run check`, which still refuse without it) run them. A light pass is recorded
  apart (`local-ci/light/<tree>.json`), never taken for a full or a short one; a full pass counts as a light one. A change
  to the gate itself (the paths listed under the short checks) adds the gate's specs: every spec under those tools
  folders and `src/push-guard/`, and every other spec that imports a changed gate file or names it by its path
  (`.github/workflows/ci.yml` from the root, or from the spec's own folder) (T7839). A push
  to your fork counts as one to the repository it forks: a remote named `<you>/<repo>` takes the checks of the one
  listed repository with that name, since its pull request runs that repository's required CI. A push
  to `main`, and a repository with the `local` gate, run every check as above.
- **Short checks** (off by default): when the repository's entry in `tools/ship/repos.json` says
  `"mergeChecks": "changed"`, which needs the `ci` gate, a push to any branch but `main` runs only the short checks:
  the scrub, the invisible characters scan, the DCO sign-off, the size rule and the commit subjects, which must hold
  before a commit is public. In the hook the scan of the pushed commits stands in for the first two, here and in the
  light checks. The typecheck, the casts check, the build and every spec, the changed files' own too, are
  left to required CI: read its result on the pull request and fix a failure there (T8077). A change to the gate
  itself (`.githooks/`, `.github/`, `tools/ci/`, `tools/ship/`, the tools its checks run or import: `tools/lib/`,
  `tools/scrub/`, `tools/dco/` and `tools/build/`, `src/push-guard/`, `package.json`, the lockfile or a
  `tsconfig*.json`) could make CI run less and still pass, so it adds the specs that witness CI itself
  (`CI_WITNESS_SPECS` in `tools/ci/gate-specs.ts`), which hold it to running every spec on every OS. When
  `tools/build/`, the package, the lockfile or a tsconfig changed, it also adds the build and the plugin's tests, as CI
  never runs those tests. Each spec file of the gate runs by itself: one that prints nothing for 5 minutes, or any other
  check for 20 (up to three times that on a busy host), is ended with every process it started, and the refusal names
  it (`tools/ci/check-run.ts`, T8191). Each finished test's result comes out at once
  (`tools/ci/finished-test-output.ts`), so that limit bounds one test, not its whole file.
  `tools/ship/ship.ts --merge` proves the tree the same way in place of the full run, then
  pushes and merges once the required CI checks pass, so the merge holds the ship slot only for those steps. A short
  pass is recorded apart (`local-ci/short/<tree>.json`), never taken for a full one; a full pass counts as a short
  one. A run without `--merge`, and every repository left at `"full"`, run every check as above.

It runs on one machine and one Node, so a failure that only another OS or Node version shows waits for CI's test
matrix.

## Security checks
- **Dependency review**: CI's `dependency review` job fails a pull request that adds or changes a dependency (an
  npm package or a GitHub Action) with a known advisory, of any severity, dev dependencies included. It is one of
  the jobs `every check passed` needs, so such a pull request cannot merge.
- **CodeQL** (`.github/workflows/codeql.yml`) scans the TypeScript on each pull request that changes more than
  Markdown and `docs/`, each push to `main` and weekly. Its findings show in the Security tab and on the pull
  request; it is not a required check, so read them.
- **Dependabot** (`.github/dependabot.yml`) proposes npm and GitHub Actions updates weekly, one grouped pull
  request per ecosystem, and never a release younger than 14 days. A proposal is never merged as it comes: check
  the exact version against the advisories and its publish date, land it as your own signed-off commit (its
  commits carry no `Signed-off-by:` line, so the DCO gate fails its pull request), and close the proposal. The
  14 days hold version updates only: a security update for an advisory comes at once, and is landed the same way.
  It proposes no major of `@types/node`, which stays on the oldest Node in `engines`, or of `typescript`, which
  moves by hand after a trial of the build, typecheck and Node's type stripping.
- **Every action is pinned** to a full commit SHA with its version in a comment (`tools/ci/security-workflows.test.ts`
  holds every workflow to it), so a moved tag cannot change what runs.
- **An outside pull request's CI runs without a maintainer's click**, so the same spec stands in for that click.
  Every workflow is written in one plain YAML shape, which the spec reads line by line and fails closed outside of:
  plain keys at two-space steps, no flow maps, no escapes, anchors or tags, no quoted value that a ` #` follows, and
  block scalars only for `run:`, `config:` and `if:`. A workflow starts only on the reviewed events: `push`,
  `pull_request`, `merge_group`, `schedule`, `workflow_dispatch`, `pull_request_target` and `workflow_run`. Each one
  started by `pull_request` or `merge_group` (read from its triggers; one it cannot read counts) runs only on
  GitHub-hosted runners, named from an allowed list (a matrix label read only from the job's own `strategy:`, or from
  the output of ci.yml's change kind job, which runs the base commit's classifier), calls no reusable workflow and uses
  only the actions on the spec's reviewed list. `pull_request_target` and `workflow_run` run main's copy of a
  workflow, so each has its own rules: a `pull_request_target` workflow uses no action, names no secret (a script's
  text included), puts no `${{ }}` expression in a `run:` line or a `script:` input (a value goes in by `env:`), reads
  only by default, lets a job write only contents and pull requests, and names in a top-level
  `# Actions policy: "<name>"` comment the repository's Actions policy (Settings > Actions > Policies) that allows
  `pull_request_target` for that file alone, which the maintainer adds with it: since 2026-12-02 GitHub starts no
  such run in a public repository without one; a `workflow_run` workflow checks out no ref or
  repository the event names (one read through an expression only in a job a fork's run never reaches), downloads no
  other run's artifacts, puts no `${{ }}` expression in a `run:` line or a `script:` input, and every job holding a
  secret (a top-level `env:` one counts for every job), an environment or a write has an `if:` (or a needed job's)
  that cannot hold on a run a fork's pull request started; a block `if:` is read only with a `>-` or `|-` header. A workflow
  writes an Actions cache (a caching action, an input or env key naming a cache or caching, or setup-node caching npm
  by itself once `package.json` names a package manager) only when it starts on `push`, `pull_request`,
  `merge_group` or `workflow_dispatch` alone, is no `release*` workflow, names no secret, writes nothing but
  `security-events`, and caches no `node_modules` or build output. Any change to these rules, or to the workflows
  past them, needs a security review first.
- **A vulnerability** is reported privately, never in an issue: [SECURITY.md](SECURITY.md).

## Branches and releases
- Every change is its own branch off `main` and lands through a pull request once every check
  passes on its head (the local gate before the push, CI after it); it is rebase-merged and the branch is deleted.
- A branch is named `<type>/<id>-<slug>` (Conventional Branch): `feat`, `fix`, `docs`, `chore`, `refactor`,
  `hotfix` or `release`, the task or issue id, then a short lowercase kebab slug, such as `fix/t12-login-loop`.
  `teamrig worktree add --task <id>` names it so. A security fix's branch names the hardening, never the flaw
  ([SECURITY.md](SECURITY.md)): name it yourself when the task's title tells the flaw. Branches named before keep their names.
- One branch, one pull request: a rebase or a conflict fix goes back to the same branch with
  `git push --force-with-lease`, so the pull request, its review and its history stay one thread. Never a new branch
  or a second pull request for the same change, and never a force-push to `main`.
- Each commit is one logical change. The `size rule` (`tools/ci/size-rule-cli.ts`, run by the local gate, CI
  and `npm run check`) fails a commit over 400 changed non-test lines or 15 non-test files whose message has
  no `Large-commit: <reason>` line: the push guard's rule at its defaults, so a pull request meets it too.
- Each commit subject is a Conventional Commit, `<type>(<area>): <what>` with the area optional, such as
  `fix(ship): ...` or `docs: ...`; the types are `feat`, `fix`, `perf`, `refactor`, `docs`, `test`,
  `build`, `ci`, `chore` and `revert`, and a `!` before the colon marks a change that breaks how people use
  teamrig. The release workflow raises the version from these subjects, and a pull request is rebase-merged with its
  commits as they are, so the `commit subjects` check (`tools/ci/commit-subjects-cli.ts`, run by the local gate, CI
  and `npm run check`) fails a commit whose subject is not one, and says how to reword it.
- Nothing is pushed to `main` directly, and release tags are set only by the release workflow.
- The `release` workflow (`.github/workflows/release.yml`, run on each push to `main`, hourly, when ci ends on the
  release branch and by hand) keeps one release pull request open through release-please
  (`release-please-config.json`): it raises the version in the plugin's `plugin.json` and `src/core/version.ts` and
  writes the notes. It writes the pull request with a short-lived
  token of the `teamrig-release-pr` App (contents and pull requests only, its id in the `RELEASE_PR_APP_ID` variable),
  minted in the `release-pr` environment, which deploys from `main` alone, and revoked when the job ends, so its ci and
  CodeQL runs start like any pull request's; runs a job token's pull request starts wait for a click (T5390). That App
  is on no ruleset's bypass list: release-please is third-party code, so it never holds the `teamrig-release` App's
  token, which may skip `main`'s review. The pull request takes main's new commits once per preview slot: on the
  first push or hourly run that finds its head older than the slot's start, or on a run by hand
  (`tools/release/pull-update.ts`). A head that cannot merge in its slot, because a release already merged in it or
  its ci failed, takes them again once its ci ended and main gained commits; any other later push in the slot only
  tags and publishes a release that merged, and a dropped or late hourly run never leaves it behind. So between slots
  its head stays still and its ci finishes once, however busy `main` is. Once the `teamrig-release` GitHub App is set up (its id in the
  `RELEASE_APP_ID` variable, its key in the `release-merge` environment), the `release merge` workflow
  (`.github/workflows/release-merge.yml`, `tools/release/release-merge.ts`) merges it on its own when ci passed on its
  head: its gate passes only one commit holding the version raises and the notes, with every check green, and the
  merge leaves a comment naming the head, paths and checks. A maintainer pauses it with the label `release: hold` on the
  release pull request (`tools/release/release-hold.ts`): the gate, the slot check and that workflow's merge leave
  the release alone until the label is taken off. Two routes a person approves do not read the label: GitHub's own
  auto-merge, which `auto-merge.yml` switches on for this pull request too, and `ship.ts merge --release`. So do not
  approve a held release on GitHub, and when you set the hold, dismiss an approval already given. The hold belongs to one
  pull request: one opened again under a new number needs the label again. To let the release go, take the
  label off, then run the `release slot` workflow by hand, which starts ci on the head again, since its hourly run can
  come hours late. The gate also holds a second release in one preview slot
  (`tools/release/channels.json`: the slots, the zone, the stable time and the soak): the first green release head
  after a slot starts merges, even late in it, except inside a quiet window (`quiet` in channels.json: this repo's
  are 00:00-08:00 Israel time and Tue 21:00 to Wed 01:00 UTC), where it waits for the window's end, and the `release slot` workflow
  (`.github/workflows/release-slot.yml`, `tools/release/release-slot.ts`) runs ci again on a held head once its next
  slot opens, so the gate sees it pass there: the gate starts it when it holds a release, and a run that finds the
  release held waits for the next slot's start, or a quiet window's end (at most 5 h a run), and then starts itself again, so no late hourly run
  delays a release; its hourly schedule is only a catch-up. Until then, or when the gate refuses, it merges like any
  pull request, through `tools/ship`: the lead approves
  a release task at the release pull request's head, and `node tools/ship/ship.ts merge <repo dir> --release T<id>
  --approved <sha>` merges it (skill `dev-ship-release`). That merge refuses a head holding anything but the version
  raises and the changelog's new notes, never opens the pull request, and asks for a new head's approval when main
  gained a commit the changelog shows, since release-please then rewrites the head; when main gained only commits it
  hides, the merge rebases the head onto main itself, with the same diff, and merges it on the same approval. Once it
  merged, the next run tags
  main `teamrig-v<version>` with the notes, builds the dist with a read-only token, signs a build provenance
  attestation of its `dist/integrity.json` in a job of its own (`teamrig kit update` checks it), and pushes main's commit with
  the dist on top to the `preview` branch, tagged `v<version>` (`tools/release/publish.ts`; its first commit
  descends from `release`'s head, `--seed release`). The marketplace entry installs from the `release` branch, the
  stable channel (a `git-subdir` source on ref `release`), which only ever moves along `preview`'s chain, so main
  ignores `plugins/teamrig/dist` and no pull request carries one.
- Stable moves once a day: `.github/workflows/release-promote.yml` runs when a `release merge` or `release slot` run
  that did its work ends, and hourly as a catch-up, and fast-forwards `release`, without force, to the newest preview release published at least `soakHours` before the last `stableAt`
  (`tools/release/promote.ts`), so every run from one move to the next picks the same release. A version listed in
  `tools/release/release-hold.json` (`{ "v0.510.0": "why" }`, written through a pull request) is skipped; only that
  one. A hotfix goes to stable at once, with no soak: once the lead approves its preview tag and sha on the release
  task, run the workflow by hand with both; it refuses a tag that names another commit, a held one and anything but a
  fast-forward. Only a person runs it by hand: a run that a workflow's own token dispatched or re-ran
  (`github-actions[bot]`) moves nothing, and neither builds a `release` run by hand (`tools/release/dispatch-actor.ts`).
- npm carries only the installer: after each promote run, the workflow's `npm` job publishes stable's
  `install-teamrig.js` as the package `teamrig` when the registry's `latest` is older (`tools/release/npm-publish.ts`;
  equal is done, newer refused). It runs main's tools on the runner's own Node with stable checked out apart as data,
  checks the script against stable's attested `dist/integrity.json`, and publishes with npm trusted publishing from
  the GitHub environment `npm`: no npm token exists, and the package refuses tokens. npm shows a version a few
  minutes after it takes the publish, so the job reads it back for up to 6 minutes; one it still cannot confirm ends
  the job red as UNCONFIRMED, never as "nothing published", and `npm-watch` checks its tarball. A bad version on npm is fixed
  forward, by a hotfix promote that publishes a newer one, or deprecated (`npm deprecate`); never unpublished, which
  burns the version anyway.
- Then the `npm-watch` job, with a read-only token and no environment, checks every version a dist-tag names and
  every one published in the last 48 hours (`tools/release/npm-watch.ts`): a release tag of its own, npm provenance
  `gh attestation verify` proves was signed by `release-promote.yml` on main, exactly the files the `npm` job packs,
  and the install script that release's attested integrity list holds. It also fails on a version published in those
  48 hours and since unpublished, and on an npm maintainers list other than the reviewed `NPM_MAINTAINERS` (names
  only). Any other version, or a read that fails, fails the run, so a publish by hand or with a stolen credential
  shows within the hour.
- Installs take the version in `plugins/teamrig/.claude-plugin/plugin.json`, not the newest commit:
  `claude plugin update` moves an install only when that version rises. A pull request never raises it: the release
  pull request does, from the commit subjects since the last release. While it is 0.x, a `feat` or a breaking
  change raises the minor, a `fix` or `perf` the patch. A spec (`tools/ci/release-workflow.test.ts`) holds
  `plugin.json`, `src/core/version.ts` and `.release-please-manifest.json` to one version, so a raise by hand
  fails, and another (`tools/lib/marketplace.test.ts`) fails a marketplace entry that gives a version of its own,
  which Claude Code ignores. How users update: [Updating the plugin](docs/how-it-works.md#updating-the-plugin).
- A change can't know the release that will ship it, so it never guesses one. A new config migration's
  `firstRelease` is `NEXT_RELEASE` (the word `next`), and a docs, guide or config-schema line that says since when a
  feature exists puts the word `next` after `since` in parentheses. The release workflow sets each one to the
  release pull request's version (`tools/release/stamp-cli.ts`). The `release stamps` check (local gate, CI,
  `npm run check`) fails on such a stamp in a file the release doesn't set it in.

## Issues
[Issues and pull requests](docs/issues-and-pull-requests.md) is the short way in, for people and their AI tools.
Each issue becomes a task teamrig tracks, so an issue carries the task's fields. Open one through a form: a blank issue
is turned off. Every form opens with a **TL;DR**: what the issue is about, in one or two short sentences of plain
words, so a reader skimming the list knows it without reading on.

| Form | Its type label | Sections (all required unless marked) |
| --- | --- | --- |
| Bug report | `bug` | TL;DR, What happened, What was expected, Steps, Version (`teamrig --version`), OS |
| Task | `task` | TL;DR, What, Why, Done when, Risks |
| Feature request | `feature` | TL;DR, Problem, Proposal, Alternatives (optional), Risks |
| Design | `design` | TL;DR, Question, Context, Options, Proposal (optional), Delivery plan (optional), Risks, Pitfalls (optional), Performance (optional); talk, not work, until agreed ([Design issues](#design-issues)) |

- **Title**: `<area>: <a plain sentence>`, such as `budget: the week line counts a retired session`.
- **Labels** are listed in `.github/labels.json`. The form sets the type. Maintainers and the GitHub watcher set
  the priority (`p1` to `p3`), the area (`area:cli`, `area:hooks`, ...) and the state (`needs-format`,
  `duplicate`, `teamrig`), which need triage rights.
- **Security problems** go through a private advisory, never a public issue: the issue chooser links it, and
  [SECURITY.md](SECURITY.md) says what to send.
- `tools/ci/github-format.ts` lists each form's sections and the pull request template's, and
  `tools/ci/github-format.test.ts` holds the forms, `labels.json` and the template to it.

## Design issues

A design issue, labelled `design`, is where we talk about how something should work before anyone builds it, in
place of a discussion forum. A maintainer opens one with the Design form; anyone else raises the question as a
Feature request. Every contributor, and the agent working for them, may join the talk in its comments; agents follow the [intake skill's design issue steps](plugins/teamrig/skills/intake/SKILL.md#a-design-issue).

- **Give your side with reasons**: a comment saying what you would do and why, what it costs and what it gives up,
  answering the earlier comments you disagree with. One comment per point, not a running log.
- **Weigh the breakdown too**: a design proposes its delivery plan (milestones that each ship working value early,
  with their deliverables and the tasks under them), its risks per option and milestone, its pitfalls with the check
  that catches each, and its expected cost in time, memory, CPU, tokens and network, each where the subject has one.
  Review the plan as closely as the pick.
- **Nothing to take yet**: no claim, no assignee, no branch, no code and no pull request until the maintainer marks
  it agreed. teamrig shows no status label on a design issue and assigns it to no one.
- **Agreed**: the maintainer posts a comment starting `Agreed:` that sums up the decision, updates the issue body to
  it and takes the `design` label off, or opens the work as new issues linked to it. From then on it is work, taken
  like any other issue.
- **Never post sensitive data**, here or anywhere public (an issue, a comment, a pull request, a commit): no secret,
  token or key, no private path, host name or e-mail address, no private log, and no security hole. A security hole
  goes through a private report, as [SECURITY.md](SECURITY.md) says; a log goes in cut to the lines that matter, with
  every private value taken out.

### Design docs

Every design doc and study lives in [`docs/design/`](docs/design), never beside the user docs, so a design is not read
as how teamrig works today.

- **When**: write one after a design issue's `Agreed:`, or as a study an issue asks for before anything is agreed.
- **Its header**: the page opens with a status line, `Status: proposed`, `Status: accepted` or `Status: replaced by
  <link>`, with the date it was written and a link to its issue.
- **A record, not a living page**: a design doc is not kept current the way user docs are. When the design changes,
  its status line changes (to `accepted`, or to `replaced by` a newer doc), and what ships is described in the user
  docs.

## Pull requests
- **The description**: the template asks for What, Why, Reach (see [Where a change lives](#where-a-change-lives)), Changes, Risks (see
  [What a change is held to](#what-a-change-is-held-to)), Old-code proof (for a fix, the regression test that fails
  on the old code), Tests and Issue (`Fixes #<n>` or `Refs #<n>`), then the checklist.
- **From a fork**: fork the repository, branch off its `main`, and open the pull request against this repository's
  `main`. CI runs it with no secrets and a read-only token, and an outside contributor's run waits for the
  maintainer to approve it.
- **Your commit e-mail**: the `Signed-off-by:` line carries your commit e-mail, and the scrub refuses an e-mail
  address in a commit message unless it is one of GitHub's no-reply addresses. Before your first commit, set the
  no-reply address GitHub shows under Settings, Emails: `git config user.email <id>+<user>@users.noreply.github.com`.
- **A branch stacked on another**: once the parent branch merged first, the merge replays only the child's own
  commits, from the parent's tip, and the child's review still holds: its leading commits that `main` now holds
  under other shas are the parent's. A parent commit after the child's own work, or a parent amended before it
  merged, is rebased by hand and reviewed again.
- **A flaky test leg**: the merge re-runs a test leg listed `flaky` in `tools/ship/repos.json` once when only it
  failed, and reads the checks once more after a GitHub server error or timeout; a second failure stops the merge.
- **A leg a docs run leaves out**: a check listed `conditional` in `tools/ship/repos.json` (teamrig's windows and
  macOS test legs) is one the run makes only for some changes; once `every check passed` passed without it, the
  merge stops waiting for it, and one that does show must pass.
- **The landing turn**: merges of one repository on the `ci` gate land one at a time. A merge whose checks passed, or
  whose head is behind main, takes the turn before it lands or catches up, the oldest first, and keeps it until it
  lands or ends, at most 2 hours on one head, so one landing never restarts the checks of every other ready merge. It
  gives the turn up as soon as it landed, before it sweeps the leftover branches. A head that already holds main lands
  past those still waiting to catch up when no one holds the turn, or its holder waits for the host. The merge of the
  task at the front (`teamrig pipeline front`) goes before older ones that wait, but never interrupts the holder's
  checks.
- **The merge queue** (off by default): when the repository's entry in `tools/ship/repos.json` says `"queue": true`,
  which needs the `ci` gate, the merge puts the pull request in GitHub's merge queue at the checked head once its
  checks pass, in place of its own merge call, and waits for the queue to land it. The queue orders the landings,
  so the merge takes no landing turn. A pull request already queued is waited on, not queued again. One the queue
  lets go unmerged stops the merge with GitHub's reason and the failed merge group run's jobs; one still queued at
  the timeout stays queued, and a merge run again waits on it. teamrig keeps it off: its main review ruleset wants an
  approval by someone other than the last pusher, which only the direct merge's bypass meets, and GitHub's queue
  honours no bypass. The release pull request has its own switch, `"queue": true` under `release`: teamrig sets it,
  since main's merge queue rule refuses the direct merge of the release tool's bot-pushed pull request, while the
  release tool, as its last pusher, leaves the review rule met. The repository's own pull requests still merge
  directly.
- **Auto-merge on at open**: the `auto-merge` workflow (`.github/workflows/auto-merge.yml`) switches GitHub's
  auto-merge on for each pull request into `main` that is not a draft, at open, reopen, ready for review and each
  push, so one that is approved and green enters the merge queue with no click. It runs `main`'s copy of the file
  (`pull_request_target`), checks out no code, holds no secret and uses the job's own token, which is on no
  ruleset's bypass list: the review and every required check still hold, and a push after the approval dismisses it.
- **A stuck check**: an awaited check running for `checkMinutes` (in `tools/ship/repos.json`, 30 when not listed)
  counts failed, its detail naming the minutes, and is never re-run as flaky; a job GitHub still lists running after
  its run completed counts done with its conclusion, else failed. So a stuck check frees the ship slot. The wait for a
  runner does not count: a check still queued is waited for until `--timeout-min`, so raise that when runners are
  scarce.
- **No CI at all**: when the head's run list shows no run, the merge reads its runs from the head commit's check
  suites. A head with no run, check suite or commit status 10 minutes after the wait began stops the merge, naming
  [githubstatus.com](https://www.githubstatus.com) and the by-hand restart: push the branch again, or close and
  reopen the pull request. The merge never restarts CI itself.
- **Review**: a code owner (`.github/CODEOWNERS`: the maintainer) reviews the code and approves the last push, and a
  new push dismisses an approval given before it. The reviewer holds it to
  [What a change is held to](#what-a-change-is-held-to) and declines a wrong direction. On a threshold, limit or trigger the reviewer asks "can this
  still fire?" and wants the spec of it firing in the real flow ([Tests](#tests)). A change to the git hooks, CI, the scrub or teamrig's guards
  (`.githooks/`, `.github/`, `tools/scrub/`, `tools/ci/`, `src/hooks/`, `src/push-guard/`, `src/secret-guard/`,
  `src/package-guard/`, `src/permissions/`) also gets a security review.
- **Rules on `main`**: `.github/rulesets/` holds the repository's rulesets, the three for `main` and the three for
  releases, imported under Settings, Rules, Rulesets. `main` lets no one push, force-push or delete it and takes a
  change only through a pull request, landed by the rebasing merge queue; `main checks` lands it only once its
  `every check passed` check from GitHub Actions passed, on a linear history; `main review` asks a code owner to
  approve the last push. The maintainer and the `teamrig-release` App, which merges the release pull request, may
  skip `main` and `main review` through a pull request only; no one skips `main checks`, since a bypass skips every
  rule of its ruleset. `tools/ci/rulesets.test.ts` holds them to `ci.yml` and `.github/CODEOWNERS`.
- **Rules on releases**: the `release` and `preview` branches, which installs read, and a `v<version>` tag, which an
  install can pin, only the release workflow's publish job may create or push (`release`, `release tags`): it pushes with a
  deploy key, the rulesets' one bypass actor, whose private half is a secret of the `release` environment, which only
  `main` may use. No one moves or deletes a `v<version>` tag, nor the `teamrig-v<version>` tag release-please puts
  on `main` (`release-please tags`).

## Scrub checks
Two checks keep private data out of the history:
1. **Generic** (in this repo, run by the hooks, the local gate and CI): absolute home paths, e-mail addresses,
   IP addresses, internal host names and the secret shapes teamrig's secret guard refuses: common tokens,
   credentials in a URL or an Authorization or API key header, and literals given to a secret-like name.
2. **Private denylist** (optional, never committed): a file of your own terms, wired in with
   `git config --local teamrig.scrubDenylist <path>`. Once configured, the hooks fail closed if
   the file is missing. The scrub runs only inside the repo's work tree, where that setting is read, and refuses
   anywhere else rather than pass on the generic check alone.

Write test data that looks like a secret by building it at runtime (for example
`'ghp' + '_' + 'x'.repeat(36)`), so the source never holds the literal.
