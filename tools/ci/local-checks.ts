import type { LocalCheck } from './local-gate.ts';

/** TypeScript's compiler, run by this Node (npm cannot be spawned without a shell on Windows). */
const TSC = 'node_modules/typescript/bin/tsc';

/** The base the commit checks compare with when `--base` is not given. */
export const DEFAULT_BASE = 'origin/main';

/**
 * Every check CI runs on a pull request, in the order the local gate runs them (fast ones first). The
 * coverage gate runs the whole test suite, so `npm test` is not repeated; `npm run build` is its three steps, run
 * before the suite, whose specs load the built plugin.
 * Unlike CI, it runs on one machine and one Node: a failure only another OS or Node shows goes unseen. It also
 * runs the plugin's own tests (its mod's engine specs) in the Claude Code installed here, which CI does not.
 */
export function localChecks(base: string): readonly LocalCheck[] {
  return [
    ...commitChecks(base),
    ...TYPECHECKS,
    ...countChecks(base),
    ...BUILD,
    { name: 'coverage gate', argv: ['node', 'tools/ci/coverage-cli.ts'] },
    { name: 'dist smoke', argv: ['node', 'tools/ci/dist-smoke-cli.ts'] },
    { name: 'fresh install', argv: ['node', 'tools/ci/fresh-install-cli.ts'] },
    { name: 'kit gate', argv: ['node', 'tools/ci/kit-gate-cli.ts'] },
    // After the build: the mod's hooks load the built dist.
    PLUGIN_TESTS,
    ...DOC_CHECKS,
  ];
}

/**
 * The light checks (check-scope.ts, T4344), about 45 s: the pre-push hook's proof of a branch whose main merges only
 * on GitHub's required checks, which run the rest (the whole suite with its coverage gate, the dist checks, the
 * fresh install and the kit gate) on every OS before anything lands. Each is the full list's own entry. They build
 * the dist, as the plugin's tests load it and main tracks none (T4355): a fresh checkout has no dist until a build writes it, and
 * the written one is ignored by git, so the checkout stays clean. The hook runs `teamrig secrets pushed` before them.
 */
export function prePushChecks(base: string): readonly LocalCheck[] {
  return [
    ...commitChecks(base),
    ...TYPECHECKS,
    ...countChecks(base),
    ...BUILD,
    PLUGIN_TESTS,
    ...DOC_CHECKS,
  ];
}

/**
 * `npm run typecheck`: the source, the tools and the specs, a tsc run each (typecheck.ts), then the plugin's mod (its
 * hooks and state contract) under the same strict flags, each its own step so the check lists stay CI's (#664). Then the casts check (T7189): a cast, a non-null assertion
 * or `any` passes the typecheck by turning it off. A short proof leaves all three to CI, which runs the typecheck and
 * the casts check's own spec over this repo (T8077).
 */
const TYPECHECKS: readonly LocalCheck[] = [
  { name: 'typecheck', argv: ['node', 'tools/ci/typecheck-cli.ts'] },
  { name: 'typecheck: mod', argv: ['node', TSC, '-p', 'tsconfig.mod.json'] },
  { name: 'casts', argv: ['node', 'tools/ci/casts-cli.ts'] },
];

/**
 * The count checks, each in a few seconds: the layer boundaries of `src`, the host and tool words in each skill, the
 * host words and the terminal words in the code outside their adapters, and the host words in the docs, which CI holds
 * through the check's own spec (tools/docs/doc-host-words.test.ts, T4875). Each fails when a count rose over the lower of the
 * branch's baseline and the base's, as CI holds it (T5014).
 */
function countChecks(base: string): readonly LocalCheck[] {
  return [
    { name: 'boundaries', argv: ['node', 'tools/ci/boundaries-cli.ts', '--base', base] },
    { name: 'provider words', argv: ['node', 'tools/ci/provider-words-cli.ts', '--base', base] },
    { name: 'host words', argv: ['node', 'tools/ci/host-words-cli.ts', '--base', base] },
    { name: 'terminal words', argv: ['node', 'tools/ci/terminal-words-cli.ts', '--base', base] },
    { name: 'doc host words', argv: ['node', 'tools/docs/doc-host-words-cli.ts', '--base', base] },
  ];
}

/**
 * `npm run build`'s six steps: the dist cleared, compiled, each script a hook runs by path bundled into one file, its
 * runtime dependencies copied in, the hosts' block replies put into the kit launcher, and its integrity list written.
 */
const BUILD: readonly LocalCheck[] = [
  { name: 'build: clean', argv: ['node', 'tools/build/clean.ts'] },
  { name: 'build: compile', argv: ['node', TSC, '-p', 'tsconfig.build.json'] },
  { name: 'build: bundle', argv: ['node', 'tools/build/bundle.ts'] },
  { name: 'build: vendor', argv: ['node', 'tools/build/vendor.ts'] },
  { name: 'build: block replies', argv: ['node', 'tools/build/block-replies-cli.ts'] },
  { name: 'build: integrity', argv: ['node', 'tools/build/integrity.ts'] },
];

/**
 * The plugin's own tests, in an empty home: no account, settings or other plugins. They need Claude Code, which a
 * contributor on another AI CLI does not have, and CI does not run them: a light proof without it skips them with a
 * note, and a full proof (`npm run check`, the maintainers' gate) still runs them (T6787).
 */
const PLUGIN_TESTS: LocalCheck = {
  name: 'plugin tests',
  argv: ['claude', 'plugin', 'test', 'plugins/teamrig'],
  isolatedHome: true,
  skipWhenAbsent: "Claude Code is needed to run them; a maintainer's full checks (npm run check) run them",
};

/** The checks that hold the docs to the code: the pictures, the configuration reference, the parity page, the links and the release stamps. */
const DOC_CHECKS: readonly LocalCheck[] = [
  { name: 'doc pictures', argv: ['node', 'tools/docs/images-cli.ts', '--check'] },
  { name: 'doc config reference', argv: ['node', 'tools/docs/configuration-cli.ts', '--check'] },
  { name: 'doc parity page', argv: ['node', 'tools/docs/parity-cli.ts', '--check'] },
  { name: 'doc links', argv: ['node', 'tools/docs/doc-check-cli.ts'] },
  { name: 'release stamps', argv: ['node', 'tools/release/stamp-cli.ts', '--check'] },
];

/**
 * The scrub of the tree and its invisible-character scan, then the scrub and the DCO sign-off of the commits since the
 * base, their size and subjects.
 */
function commitChecks(base: string): readonly LocalCheck[] {
  return [...signedScrubbed(base), ...commitShape(base)];
}

/**
 * The scrub of the tree and its scan for raw invisible format characters, then the scrub and the DCO sign-off of the
 * commits since the base. The scan takes seconds and a hit hides from every reader, so the short checks run it too.
 */
function signedScrubbed(base: string): readonly LocalCheck[] {
  const range = `${base}..HEAD`;
  return [
    { name: 'scrub: tree', argv: ['node', 'tools/scrub/cli.ts', '--tree'] },
    { name: 'invisible characters', argv: ['node', 'tools/ci/invisible-chars-cli.ts'] },
    { name: 'scrub: commits', argv: ['node', 'tools/scrub/cli.ts', '--range', range] },
    { name: 'DCO', argv: ['node', 'tools/dco/cli.ts', '--range', range] },
  ];
}

/** The checks `pushedScrub` covers, by name. */
const COVERED_BY_PUSHED_SCRUB: ReadonlySet<string> = new Set(['scrub: tree', 'invisible characters', 'scrub: commits']);

/**
 * The scrub of one pushed commit (tools/scrub/pushed.ts, T8107): its whole tree, every version the
 * commits its remote's main lacks add, and their messages, for private data and raw invisible characters, read from
 * git's objects in seconds. The pre-push hook runs it for every commit sent, whatever a pass record says: a
 * record proves a tree, never the commits behind it.
 */
export function pushedScrub(commit: string, remote: string): LocalCheck {
  return { name: 'scrub: pushed', argv: ['node', 'tools/scrub/cli.ts', '--pushed', commit, '--remote', remote] };
}

/** The checks left to run on a commit whose `pushedScrub` passed: all but the scans it covers. */
export function besidePushedScrub(checks: readonly LocalCheck[]): readonly LocalCheck[] {
  return checks.filter((check) => !COVERED_BY_PUSHED_SCRUB.has(check.name));
}

/**
 * The size rule and the commit subjects of the commits since the base. Each takes under a second, and a miss found
 * only at CI means a rewritten, re-pushed branch, so a short proof runs them too (security's condition C1, T4080).
 */
function commitShape(base: string): readonly LocalCheck[] {
  return [
    { name: 'size rule', argv: ['node', 'tools/ci/size-rule-cli.ts', '--base', base] },
    { name: 'commit subjects', argv: ['node', 'tools/ci/commit-subjects-cli.ts', '--base', base] },
  ];
}

/**
 * The short checks (check-scope.ts, T3414), for a branch whose main merges only on GitHub's required checks: what must
 * hold before a commit is public or costs a rewritten branch (the commit checks: scrub, invisible characters, DCO
 * sign-off, size and subjects), and what CI cannot prove itself. Everything else CI runs on the pull request is left to
 * it, the typecheck and the changed files' specs too: run here as well, they held the shared host for up to 90 min a push
 * and failed on its load (T8077). CI cannot prove two things. A change to the gate can make CI run less and still pass,
 * so it runs the given witness specs (gate-specs.ts `CI_WITNESS_SPECS`), which need no build, and fails when one of them
 * is gone. The plugin's tests never run in CI, so a change of the build's inputs runs them, after the build they load (security's G3, T7839).
 * The pre-push hook runs `teamrig secrets pushed` before them.
 */
export function shortChecks(base: string, witnesses: readonly string[], buildChanged: boolean): readonly LocalCheck[] {
  const witness: readonly LocalCheck[] =
    witnesses.length === 0 ? [] : [{ name: 'CI witness specs', argv: ['node', '--test'], specs: witnesses, needs: witnesses }];
  return [...commitChecks(base), ...witness, ...(buildChanged ? [...BUILD, PLUGIN_TESTS] : [])];
}

/**
 * The checks of a light proof of a change to the gate itself (security's C2 and G4, T4080, T7839): the light checks,
 * which hold the build the specs load and the plugin's tests, then the given gate specs (gate-specs.ts). The whole suite
 * and its coverage gate stay with required CI, which runs them on every OS for any gate change; a proof here keeps its
 * own scope's record, never a full one.
 */
export function gateChecks(base: string, specs: readonly string[]): readonly LocalCheck[] {
  const own = prePushChecks(base);
  return specs.length === 0 ? own : [...own, { name: 'gate specs', argv: ['node', '--test'], specs }];
}

/**
 * The paths whose change is a change to the gate itself (security's condition C2, T4080): its hooks, CI workflows,
 * local and ship tools, the tools its checks run or import (lib, scrub, dco and build), the push guard, and what every
 * spec depends on (the package, its lockfile and the TypeScript configs). A change there can break a spec no changed
 * file sits beside, or the gate that would find it, so a light proof of it runs the gate's specs too (gateChecks, T7839)
 * and a short one the specs that witness CI itself (shortChecks, T8077).
 */
const GATE_PATHS: readonly RegExp[] = [
  /^\.githooks\//,
  /^\.github\//,
  /^tools\/ci\//,
  /^tools\/ship\//,
  /^tools\/(?:lib|scrub|dco|build)\//,
  /^src\/push-guard\//,
  /^package(-lock)?\.json$/,
  /^tsconfig[^/]*\.json$/,
];

/** The changed paths that change the gate itself (GATE_PATHS), in the order given. */
export function gateChanges(changed: readonly string[]): string[] {
  return changed.filter((path) => GATE_PATHS.some((pattern) => pattern.test(path)));
}

/**
 * The folders whose specs `npm test` runs (package.json's `test` script). The plugin's own specs elsewhere are its
 * mod's engine specs: they import `claude-code`, which only Claude Code's mod harness (`claude plugin test`) resolves,
 * so plain `node --test` fails on them (T4694).
 */
export const NPM_TEST_ROOTS: readonly string[] = ['src/', 'tools/'];
