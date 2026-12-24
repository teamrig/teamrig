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
 * `npm run typecheck`: the source, then the plugin's mod (its hooks and state contract) under the same strict flags,
 * each its own step so the check lists stay CI's (#664). Then the casts check (T7189): a cast, a non-null assertion
 * or `any` passes the typecheck by turning it off, and the check takes seconds, so a short proof finds one before CI.
 */
const TYPECHECKS: readonly LocalCheck[] = [
  { name: 'typecheck', argv: ['node', TSC, '-p', 'tsconfig.json'] },
  { name: 'typecheck: mod', argv: ['node', TSC, '-p', 'tsconfig.mod.json'] },
  { name: 'casts', argv: ['node', 'tools/ci/casts-cli.ts'] },
];

/**
 * The three count checks, each in a few seconds: the layer boundaries of `src`, the host and tool words in each skill,
 * and the host words in the code outside the host adapters. Each fails when a count rose over the lower of the
 * branch's baseline and the base's, as CI holds it (T5014).
 */
function countChecks(base: string): readonly LocalCheck[] {
  return [
    { name: 'boundaries', argv: ['node', 'tools/ci/boundaries-cli.ts', '--base', base] },
    { name: 'provider words', argv: ['node', 'tools/ci/provider-words-cli.ts', '--base', base] },
    { name: 'host words', argv: ['node', 'tools/ci/host-words-cli.ts', '--base', base] },
    { name: 'terminal words', argv: ['node', 'tools/ci/terminal-words-cli.ts', '--base', base] },
  ];
}

/** `npm run build`'s four steps: the dist cleared, compiled, its runtime dependencies copied in and its integrity list written. */
const BUILD: readonly LocalCheck[] = [
  { name: 'build: clean', argv: ['node', 'tools/build/clean.ts'] },
  { name: 'build: compile', argv: ['node', TSC, '-p', 'tsconfig.build.json'] },
  { name: 'build: vendor', argv: ['node', 'tools/build/vendor.ts'] },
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
 * The short checks (check-scope.ts, T3414): the commit checks (scrub, invisible characters, DCO sign-off, size and
 * subjects), the typechecks and the casts check, and the given specs, for a branch whose main merges only on GitHub's required checks, which run the whole suite on
 * the pull request. The pre-push hook runs `teamrig secrets pushed` before them. With no spec to run, the specs' check
 * is left out.
 */
export function shortChecks(base: string, specs: readonly string[]): readonly LocalCheck[] {
  const checks = [...commitChecks(base), ...TYPECHECKS];
  return specs.length === 0 ? checks : [...checks, { name: 'changed specs', argv: ['node', '--test', ...specs] }];
}

/**
 * The checks of a short or light proof of a change to the gate itself (security's C2, T4080, narrowed by G1 to G5 in
 * T7839): the scope's own checks, the build, as the specs load the built dist, and the given gate specs (gate-specs.ts),
 * plus the plugin's tests when the build's inputs changed, as CI never runs them. The light checks hold the build and
 * the plugin's tests already. The whole suite and its coverage gate stay with required CI, which runs them on every OS
 * for any gate change; a proof here keeps its own scope's record, never a full one.
 */
export function gateChecks(scope: 'light' | 'short', base: string, specs: readonly string[], buildChanged: boolean): readonly LocalCheck[] {
  const own = scope === 'light' ? prePushChecks(base) : [...commitChecks(base), ...TYPECHECKS, ...BUILD, ...(buildChanged ? [PLUGIN_TESTS] : [])];
  return specs.length === 0 ? own : [...own, { name: 'gate specs', argv: ['node', '--test', ...specs] }];
}

/**
 * The paths whose change is a change to the gate itself (security's condition C2, T4080): its hooks, CI workflows,
 * local and ship tools, the tools its checks run or import (lib, scrub, dco and build), the push guard, and what every
 * spec depends on (the package, its lockfile and the TypeScript configs). A change there can break a spec no changed
 * file sits beside, or the gate that would find it, so a short or light proof of it runs the gate's specs too
 * (gateChecks, gate-specs.ts, T7839).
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

const SPEC = /\.test\.ts$/;
/** A file's extension, the last dot of its name on; a name with no dot has none. */
const EXTENSION = /\.[^./]+$/;

/**
 * The folders whose specs `npm test` runs (package.json's `test` script). The plugin's own specs elsewhere are its
 * mod's engine specs: they import `claude-code`, which only Claude Code's mod harness (`claude plugin test`) resolves,
 * so plain `node --test` fails on them (T4694).
 */
export const NPM_TEST_ROOTS: readonly string[] = ['src/', 'tools/'];

/**
 * The specs of the changed files that `npm test` runs, sorted, each once: a changed spec, and the `<stem>.test.ts`
 * beside any other changed file `<stem>.<ext>` (so `repos.json` brings `repos.test.ts`), each only when it exists in
 * the tree and sits under one of {@link NPM_TEST_ROOTS}.
 */
export function changedSpecs(changed: readonly string[], exists: (path: string) => boolean): string[] {
  const specs = changed.map((path) => (SPEC.test(path) ? path : path.replace(EXTENSION, '.test.ts')));
  const run = (path: string): boolean => SPEC.test(path) && NPM_TEST_ROOTS.some((root) => path.startsWith(root)) && exists(path);
  return [...new Set(specs.filter(run))].sort();
}
