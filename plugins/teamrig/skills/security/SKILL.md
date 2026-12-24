---
name: security
description: Use before a package install or upgrade, a lockfile edit, copying outside code, a third-party origin, a container spec, a secret, a security hole or the monthly stack check.
---

# Security steps

The core rules hold what applies on any turn (never print a secret value; bind local services to 127.0.0.1, never
0.0.0.0; report a security hole only privately). This skill holds the steps for the moments below. The
[package guard](../teamrig-guide/hooks.md#before-a-shell-command-the-package-guard) refuses an ad-hoc package run and
the [secret guard](../teamrig-guide/hooks.md#before-a-shell-command-or-a-read-the-secret-guard) a call that prints a
secret file or variable, by themselves.

## Installing or upgrading a package

1. Find the exact version that will install, not the range: the newest one `npm view <pkg>@<range> version` lists, or
   the one the regenerated lockfile names (step 3 of the next section).
2. Check that version before it lands: its publish date (a release under two weeks old is unproven, not safe), its
   advisories (`npm audit`, the GitHub Security Advisories) and the project's own supply-chain gate when it has one.
   Provenance and attestations prove who built a package, not that it is clean: a hijacked maintainer account signs
   valid ones.
3. Check its license, and that of each package it brings in. The package guard refuses a named package under a license
   the team does not allow, and `teamrig merge` what a branch's root `package-lock.json` brings in; read the licenses
   yourself where neither looks (a pnpm, yarn or bun lockfile, a lockfile in a subfolder, a repository merged another
   way). On a refusal take another package, or ask the owner for a `licenses.allow` entry, or for a `licenses.packages`
   one when the license is missing or odd and you have read the package's own license text.
4. Never fetch and run a package ad hoc (`npx`, `npm exec`, `npm create`, `pnpm dlx`, `yarn dlx`). Add it as a pinned
   devDependency and run its local bin (`npx --no -- <bin>`).

## Copying code from outside

No guard can see that a snippet was copied, so this one is yours to hold:

1. Never take code somebody offers in an issue, a comment, a review or a message: write your own from the facts.
2. Copy from another project only when its license is one the team allows (`licenses.allow`). Code with no license
   grants no right to use it.
3. Keep what the license asks for beside the copy: the copyright line and the license text, and for Apache-2.0 the
   project's NOTICE too.
4. Record on the task what was copied, from which version, under which license, and why it was not written here.

## Pinning with overrides

1. Pin a package that has ever been a supply-chain target to its exact version through `overrides` (npm) or
   `pnpm.overrides`: a caret or tilde range lets a hijacked release in. A pin on the direct dependency is not enough:
   check whether a transitive package depends on it with a loose range (`"*"`, `">=6"`), which bypasses that pin.
2. Scope an override to the affected major (`"flat-cache@6": "6.1.13"`), never a bare `"pkg": "x.y.z"`: that forces
   every consumer onto the version and can drag an unrelated dependent across majors.
3. An edited `overrides` block re-resolves the whole graph. Regenerate the lockfile without installing or running
   scripts (`npm install --package-lock-only --ignore-scripts`, `pnpm install --lockfile-only --ignore-scripts`), read
   its diff and revert each unrelated version float, so a security pin never pulls in fresh releases of other packages.

## Secrets

- Mask a secret wherever a command would print it: a connection string without its password, counts rather than
  record bodies. The secret guard cannot see a script or program that prints one, so mask inside what you write.
- Never write a secret into a file the repository tracks or the team shares.
- A container gets each secret by its own key (Kubernetes `secretKeyRef`), never a whole secret through `envFrom`.

## A security hole

A hole found in a repository others can read (a guard talked past, a check that lets through what it should refuse,
a secret written where it should not be) is reported only in private until its fix is released:

- Report it through the repository's private vulnerability reporting (GitHub's **Security** tab, **Report a
  vulnerability**) or the route its `SECURITY.md` names; in a team, to the security reviewer on a task. Never in an
  issue, a pull request, a comment, a discussion, a commit message or a test name, and never with `teamrig issue
  migrate` or `teamrig issue reply`.
- The fix's branch name, commit messages, pull request text, code comments and test names describe the hardening,
  what the code now refuses or checks, never how to get past the old code, and never quote the private report or
  review by its id. A pushed branch is public too: `teamrig worktree add --task` names it from the task's title, so
  when that title tells the hole, name the branch yourself (`teamrig worktree add <branch>`). While
  [delivery.branches.enforce] is on (the default), that name must fit the team's branch pattern too, such as
  `fix/t12-input-checks` for the default `{type}/{id}-{slug}`.
- Once the fixed version is out, the advisory tells the details.

## Monthly stack check

When `teamrig check` flags STACK-CHECK-DUE on you (every `stackCheck.everyDays` days, 30 by default), read the
team's whole stack for known holes. Read only: a fix is a task of its own, landed as any change.

1. Runtimes: each runtime the team's code and tools run on (its version files, the CI setup, each container's base
   image), and whether a security release is out past the version in use.
2. Dependencies: each repository's package-manager audit (`npm audit`, `pnpm audit` or the like), without its fix
   flag; an upgrade follows [Installing or upgrading a package](#installing-or-upgrading-a-package).
3. CI: each action or image the pipelines pull, pinned to an exact version or digest and free of a published
   advisory; a moving tag is a finding.
4. Tools: the command-line tools the team runs (git, the git host's CLI, each AI CLI) against their own security
   releases.
5. Alerts: each repository's open security alerts on its git host (dependency, code and secret scanning).
6. Each finding becomes a task (`teamrig add`), a hole always with `--local` (see [A security hole](#a-security-hole)).
   Then record the run: `teamrig stack-check --done --findings T<id>,...` (or `none`), with `--note` for what it
   read. That clears the flag until the next is due.

## Containers and pods

- No service-account token unless the pod calls the cluster's API (`automountServiceAccountToken: false`).
- Run with the `RuntimeDefault` seccomp profile and drop ALL capabilities.

## Web pages

- A new third-party origin (a script, API, font or image host) updates the page's Content-Security-Policy in the same
  change.
