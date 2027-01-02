# Working on teamrig

<!-- Drawn from CLAUDE.md by `npm run docs:agents`: edit CLAUDE.md, never this file. -->

> For an AI CLI that reads AGENTS.md: these are the same rules every contributor works by. A project skill named
> below is a file: open its SKILL.md and follow its steps before that job.

The rules below apply on every turn. [CONTRIBUTING.md](CONTRIBUTING.md) is the methodology they come from, and the
project skills in `.claude/skills/` hold the steps of each repeated job. `AGENTS.md` is drawn from this file for AI
CLIs that read only it (`npm run docs:agents`): edit this file, never that one.

- **Generic first**: teamrig is its own main user, so weigh every solution before you build it. One any team using
  teamrig would need ships in the plugin for every user (a command or flag, a config key with a default, a hook, a
  plugin skill); only work on this repo goes in `.claude/skills/dev-*` or `tools/`, and only what hinges on one
  team stays in its team rules or session skills. The test is in CONTRIBUTING.md, [Where a change
  lives](CONTRIBUTING.md#where-a-change-lives); the task and the pull request say which reach it has: `plugin`,
  `contributors`, `dev-only (<why>)` or `team`, and a dev-only change of `tools/` names its plugin carrier.
- **Weigh every user and tool**: before a feature or fix, ask how it behaves on every AI CLI, OS, tracker, team shape
  and size, with defaults that streamline the work; only a truly specific change stays narrow. The questions are in
  CONTRIBUTING.md, [How it behaves for everyone](CONTRIBUTING.md#how-it-behaves-for-everyone).
- **Every AI CLI**: every fix or feature says per host (Claude Code, Codex CLI, Antigravity CLI, any other adapter)
  `needed`, `covered` or `n/a` with the reason, on the task and in the pull request, and is built once behind the host
  port; `dev-every-ai-cli` holds the steps.
- **A branch per change**, cut from the newest `origin/main`; it lands through a pull request, never a push to `main`.
  A rebase or conflict fix goes back to the same branch with `git push --force-with-lease`: one branch, one pull
  request, never a new branch for the same change.
- **Tests with the change**: a new behaviour gets a test that fails without it, a bug fix a regression test that fails
  on the old code. `node:test` files sit beside the code as `<name>.test.ts`, using the fakes in `src/testing/`. No
  skipped or todo tests, and never lower a floor in `tools/ci/coverage.json`.
- **Typed code, no casts**: no `any`, no `as unknown as`, no `as Foo`, no `x!`; narrow `unknown` with a type guard
  (`as const` and `satisfies` are fine). `node tools/ci/casts-cli.ts` refuses each in the local gate.
- **Small commits**: one logical change per commit (a fix with its tests, a refactor apart from what it enables, a
  mechanical change alone), committed as each step passes. A commit past 400 changed non-test lines or 15 non-test
  files carries a `Large-commit: <reason>` line.
- **Signed off**: every commit is `git commit -s` (DCO).
- **Dist and version**: never commit `plugins/teamrig/dist`: main ignores it, `npm run build` writes it for the
  checks, and the release workflow publishes it to the `release` branch, which installs read. Never raise the version in `plugins/teamrig/.claude-plugin/plugin.json` or `src/core/version.ts`: the release pull
  request does, from the commit subjects.
- **Conventional subjects**: `<type>(<area>): <what>`, the area optional; the types are `feat`, `fix`, `perf`,
  `refactor`, `docs`, `test`, `build`, `ci`, `chore` and `revert`, with `!` before the colon for a breaking change.
- **Docs in the same pull request**: `dev-update-docs` says which page each kind of change touches.
- **No private data**: no home paths, e-mail addresses, host names or secrets in code, tests, docs or commit
  messages; the scrub refuses them.
- **Gates**: the push is the gate: a plain `git push`, whose pre-push hook runs the local gate, only its short checks
  on a branch when `tools/ship/repos.json` sets `"mergeChecks": "changed"` (required CI then runs the whole suite on
  the pull request). Never run `npm run check` before a push: it repeats CI's whole suite on the host, 20 min or more
  a run, and holds every queued step behind it. Run it only to reproduce a CI failure. Never `--no-verify`.

## Project skills

| Skill | Use it for |
| --- | --- |
| [`dev-add-adapter`](.claude/skills/dev-add-adapter/SKILL.md) | a new connector, AI CLI host or terminal, or a port or choice on one: behind the interface, the user decides |
| [`dev-every-ai-cli`](.claude/skills/dev-every-ai-cli/SKILL.md) | every fix or feature: per AI CLI needed, covered or n/a, built once behind the host port, tested per host |
| [`dev-add-command`](.claude/skills/dev-add-command/SKILL.md) | a new CLI command, or a flag on one |
| [`dev-add-config-key`](.claude/skills/dev-add-config-key/SKILL.md) | a new key in the team config |
| [`dev-update-docs`](.claude/skills/dev-update-docs/SKILL.md) | the docs a change must update, and the checks that hold them to the code |
| [`dev-ship-change`](.claude/skills/dev-ship-change/SKILL.md) | from the last commit to the merge: checks, push, pull request |
| [`dev-ship-release`](.claude/skills/dev-ship-release/SKILL.md) | how the release pull request merges: the release App on green checks, or `ship.ts merge --release` on the lead's approval when it did not |
| [`dev-github-intake`](.claude/skills/dev-github-intake/SKILL.md) | a maintainer taking in issues and pull requests: the plugin's intake skill plus this repository's labels, guarded paths and landing |
