import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { EXIT_CLEAN, EXIT_FINDINGS, EXIT_USAGE } from '../lib/exit.ts';
import { createGit, type Git } from '../lib/git.ts';
import { ENV } from '../../src/core/home.ts';
import { lowerStep, NODE_PRIORITIES } from '../../src/core/priority.ts';
import { runMain } from '../lib/run-main.ts';
import { readProfiles } from '../ship/repos.ts';
import { type CheckScope, pushScope } from './check-scope.ts';
import { CI_WITNESS_SPECS, buildChanges, gateSpecs, npmSpecs } from './gate-specs.ts';
import { besidePushedScrub, DEFAULT_BASE, gateChanges, gateChecks, localChecks, prePushChecks, pushedScrub, shortChecks } from './local-checks.ts';
import { type LocalCheck, type Verdict, machineDeps, parsePushUpdates, proveHead, provePush } from './local-gate.ts';

/**
 * The local gate (see local-gate.ts): proves the checked-out tree with every check CI runs, once per tree.
 * `--pre-push` is the pre-push hook: it reads the pushed commits from stdin and proves each one with the scope
 * check-scope.ts picks: for a branch of a repo with the `ci` gate, the light checks (T4344), or the short checks
 * when its repos.json entry says `"mergeChecks": "changed"`; every check for any other push. Before them it scans each
 * pushed commit (`pushedScrub`, T8107), so a light or short proof there leaves out the scans that one covers. Its record
 * then lists fewer checks and still proves the tree to `--light` or `--short` by hand: it is written only after that scan
 * read the same tree. A full proof runs them all, since `teamrig merge` reads its record too.
 * `--light` and `--short` prove the checkout with those checks; `ship.ts --merge` runs `--short` on such a repo (T3414).
 * Nothing skips it: a push with `--no-verify` is not allowed.
 */
async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: {
      base: { type: 'string', default: DEFAULT_BASE },
      'pre-push': { type: 'boolean', default: false },
      light: { type: 'boolean', default: false },
      short: { type: 'boolean', default: false },
    },
    strict: true,
    // git passes the pre-push hook the remote's name and URL; the URL names the repo whose switch sets the scope.
    allowPositionals: true,
  });
  // Below normal, as a queued step runs: the pre-push hook and a hand run start the whole suite outside the host
  // queue, and at normal priority they took the CPU from the owner's terminal and from the queued steps (T4064). Under
  // a queued step the queue has set the priority, normal for a blocker's, so the gate keeps it (T7966).
  if ((process.env[ENV.hostLock] ?? '') === '') {
    lowerStep(NODE_PRIORITIES, process.pid);
  }
  const git = createGit(process.cwd());
  const root = (await git.text(['rev-parse', '--show-toplevel'])).trim();
  const deps = machineDeps(root, process.env, (line) => console.log(line));
  if (!values['pre-push']) {
    if (values.light && values.short) {
      console.error('local: --light and --short are two scopes: give one');
      return EXIT_USAGE;
    }
    const scope: CheckScope = values.short ? 'short' : values.light ? 'light' : 'full';
    return exitOf(await proveHead(await checksOf(scope, values.base, root, git), deps, scope));
  }
  const [remote, remoteUrl] = positionals;
  if (remote === undefined) {
    console.error("local: --pre-push needs the remote's name, as git gives it to the hook");
    return EXIT_USAGE;
  }
  const updates = parsePushUpdates(readFileSync(0, 'utf8'));
  const scope = pushScope(readProfiles(), remoteUrl, updates.map((update) => update.remoteRef));
  const checks = await checksOf(scope, values.base, root, git);
  return exitOf(await provePush(updates, (commit) => pushedScrub(commit, remote), scope === 'full' ? checks : besidePushedScrub(checks), deps, scope));
}

/**
 * The checks a proof of the scope runs, each partial one saying what it leaves to CI. A short one holds only the commit
 * checks, plus, when a changed file is part of the gate (gateChanges, T4080), the specs that witness CI itself and, for a
 * build input, the build and the plugin's tests, which CI never runs (T8077). A light one of such a change adds the
 * gate's specs to its own checks (#1825, T7839). The whole suite stays with required CI, which runs it on every OS.
 */
async function checksOf(scope: CheckScope, base: string, root: string, git: Git): Promise<readonly LocalCheck[]> {
  if (scope === 'full') return localChecks(base);
  const lines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const gate = gateChanges(lines(await git.text(['diff', '--name-only', '--no-renames', `${base}...HEAD`])));
  const since = `${gate.length} changed file(s) of the gate itself since ${base}`;
  const files = gate.map((path) => `\n  ${path}`).join('');
  if (scope === 'short') {
    const witnesses = gate.length === 0 ? [] : CI_WITNESS_SPECS;
    const build = buildChanges(gate).length > 0;
    const added = gate.length === 0 ? '' : `; ${since} add ${witnesses.length} spec(s) that witness CI itself${build ? ", the build and the plugin's tests" : ''}`;
    console.log(`short checks: scrub and commit checks${added}; required CI runs the typecheck, the build and the whole suite on the pull request${files}`);
    return shortChecks(base, witnesses, build);
  }
  if (gate.length === 0) {
    console.log('pre-push checks: scrub, commit checks, typecheck, build, plugin tests and docs; required CI runs the whole suite, the dist checks and the fresh install on the pull request');
    return prePushChecks(base);
  }
  const tracked = npmSpecs(lines(await git.text(['ls-files', '--', '*.test.ts'])));
  const specs = gateSpecs(gate, tracked, (path) => readFileSync(join(root, path), 'utf8'));
  console.log(`pre-push checks: ${since}, so they add ${specs.length} spec(s) of the gate; required CI runs the whole suite on the pull request${files}`);
  return gateChecks(base, specs);
}

function exitOf(verdict: Verdict): number {
  if (verdict.passed) return EXIT_CLEAN;
  console.log(`local checks: REFUSED ${verdict.reason}`);
  return EXIT_FINDINGS;
}

process.exitCode = await runMain('local', main, (line) => console.error(line));
