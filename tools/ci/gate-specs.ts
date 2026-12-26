import { posix } from 'node:path';
import { NPM_TEST_ROOTS, gateChanges } from './local-checks.ts';

/**
 * The folders of the gate that hold specs (security's G1, T7839): under the light scope a change anywhere in the gate
 * runs all of them, not only the changed folder's, as the gate's workflows, hooks, package and TypeScript configs hold no
 * specs of their own. The short scope runs only {@link CI_WITNESS_SPECS} of them.
 */
export const GATE_SPEC_FOLDERS: readonly string[] = ['tools/ci/', 'tools/ship/', 'tools/lib/', 'tools/scrub/', 'tools/dco/', 'tools/build/', 'src/push-guard/'];

/**
 * The specs a short proof of a change to the gate runs (T8077). On a pull request ci.yml and the scripts it calls are the
 * change's own, so a change that makes CI run less can be green there: these are the second witness, outside CI, that it
 * still runs every spec on every OS (the workflow, the suite's patterns and shards, the change kinds that skip steps, the
 * summary that needs every job) and that the push still picks its scope and checks. With them green, a spec CI alone runs
 * cannot go missing unseen. Each takes under half a minute and none loads the built dist, so no build runs before
 * them. One that is gone (deleted or renamed) fails the proof by name before any of them runs, through the check's `needs`
 * (local-gate.ts): `node --test` alone passes over a missing file as long as it finds another.
 */
export const CI_WITNESS_SPECS: readonly string[] = [
  'tools/ci/change-kind-cli.test.ts',
  'tools/ci/change-kind.test.ts',
  'tools/ci/check-scope.test.ts',
  'tools/ci/ci-workflow.test.ts',
  'tools/ci/every-check-cli.test.ts',
  'tools/ci/every-check.test.ts',
  'tools/ci/gate-specs.test.ts',
  'tools/ci/local-checks.test.ts',
  'tools/ci/local-gate.test.ts',
  'tools/ci/security-workflows.test.ts',
  'tools/ci/suite-cli.test.ts',
  'tools/ci/suite-run.test.ts',
  'tools/ci/suite.test.ts',
  'tools/ship/repos.test.ts',
];

/** The inputs of the plugin's build (security's G3): its tools, the package, its lockfile and the TypeScript configs. */
const BUILD_INPUTS: readonly RegExp[] = [/^tools\/build\//, /^package(-lock)?\.json$/, /^tsconfig[^/]*\.json$/];

const SPEC = /\.test\.ts$/;

/** A string literal with no quote, line break or `${` in it: an import specifier or a path a spec reads. */
const LITERAL = /(['"`])([^'"`\r\n$]+)\1/g;

/** The changed files the plugin's build takes in, in the order given: their change also runs the build and the plugin's tests, which CI never runs. */
export function buildChanges(changed: readonly string[]): string[] {
  return changed.filter((path) => BUILD_INPUTS.some((pattern) => pattern.test(path)));
}

/** The tracked files that are specs `npm test` runs: a `.test.ts` under one of {@link NPM_TEST_ROOTS}, never the plugin's mod specs. */
export function npmSpecs(tracked: readonly string[]): string[] {
  return tracked.filter((path) => SPEC.test(path) && NPM_TEST_ROOTS.some((root) => path.startsWith(root)));
}

/**
 * The repo paths a spec names in its string literals: each literal as a path from the root (`read('package.json')`),
 * and a relative one also from the spec's folder (an import, or `new URL('../../.github/...', import.meta.url)`).
 * A path built at run time (`join('.github', ...)`, a template) is not seen.
 */
function namedPaths(spec: string, text: string): Set<string> {
  const folder = posix.dirname(spec);
  const named = new Set<string>();
  for (const match of text.matchAll(LITERAL)) {
    const value = match[2] ?? '';
    named.add(value);
    if (value.startsWith('./') || value.startsWith('../')) named.add(posix.join(folder, value));
  }
  return named;
}

/**
 * The specs a change of the gate runs under the light scope, sorted, each once (security's G1 and G2, and
 * the lead's by-path rule, T7839): every spec under {@link GATE_SPEC_FOLDERS}, and every other spec that imports a
 * changed file of the gate or reads it by its path. None when no file of the gate changed. Required CI runs the whole
 * suite on every OS anyway, as it classifies any gate path as code; these are the local witnesses of the gate itself.
 */
export function gateSpecs(changed: readonly string[], specs: readonly string[], read: (spec: string) => string): string[] {
  const gate = gateChanges(changed);
  if (gate.length === 0) return [];
  const inFolders = specs.filter((spec) => GATE_SPEC_FOLDERS.some((folder) => spec.startsWith(folder)));
  const naming = specs.filter((spec) => !inFolders.includes(spec)).filter((spec) => {
    const named = namedPaths(spec, read(spec));
    return gate.some((path) => named.has(path));
  });
  return [...new Set([...inFolders, ...naming])].sort();
}
