import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DEFAULT_COMMITS } from '../../src/config/defaults.ts';
import { docLinkHold } from '../../src/merge/doc-links.ts';
import { GIT_MERGE } from '../../src/merge/git.ts';
import { GIT_COMMIT_LOG } from '../../src/push-guard/git.ts';
import { revisionsFromGithubEnv, type Revisions } from '../ci/github-range.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { runMain } from '../lib/run-main.ts';

/** The base a local run compares with when `--base` is not given. */
const DEFAULT_BASE = 'origin/main';

/**
 * The plugin's doc links gate (src/merge/doc-links.ts) over this repository's own pages: a change of code a docs page
 * says it describes also changes the page, or says in a commit why the page still holds (T4875). Pull requests here
 * land through ship.ts and GitHub, which never run `teamrig merge`'s gates, so the gate's config key cannot hold them.
 */
async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      github: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const { base, head }: Revisions = values.github
    ? await revisionsFromGithubEnv(process.env, (path) => readFile(path, 'utf8'))
    : { base: values.base ?? DEFAULT_BASE, head: 'HEAD' };
  if (base === undefined) {
    console.log('doc-links: no base commit to compare with (a new branch), nothing to check');
    return EXIT_CLEAN;
  }
  const held = docLinkHold(
    { heldBy: 'the doc links check', top: process.cwd(), branch: 'this change', head, onto: base, testPatterns: DEFAULT_COMMITS.testPatterns },
    { git: GIT_MERGE, commitLog: GIT_COMMIT_LOG },
  );
  console.log(`doc-links: ${held ?? `no page is left behind by the code changed in ${base}..${head}`}`);
  return held === undefined ? EXIT_CLEAN : EXIT_FINDINGS;
}

process.exitCode = await runMain('doc-links', main, (line) => console.error(line));
