import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { EXIT_CLEAN, EXIT_USAGE } from '../lib/exit.ts';
import { createGit } from '../lib/git.ts';
import { runMain } from '../lib/run-main.ts';
import { dispatchRefusal } from './dispatch-actor.ts';
import { MANIFEST, outputLines, releaseTarget } from './target.ts';

/**
 * Run by the release workflow's build job in the checkout it builds: prints the release's version and commit. A run by
 * hand (main-as-is publishes main's commit with no release pull request) that a workflow's own token started prints
 * nothing, so nothing is built or published (dispatch-actor.ts).
 */
async function main(): Promise<number> {
  const refusal = dispatchRefusal(process.env);
  if (refusal !== undefined) {
    console.error(`release: ${refusal}`);
    return EXIT_USAGE;
  }
  const { values } = parseArgs({
    options: { expect: { type: 'string', default: '' } },
    strict: true,
    allowPositionals: false,
  });
  const sha = (await createGit(process.cwd()).text(['rev-parse', 'HEAD'])).trim();
  process.stdout.write(outputLines(releaseTarget(readFileSync(join(process.cwd(), MANIFEST), 'utf8'), sha, values.expect)));
  return EXIT_CLEAN;
}

process.exitCode = await runMain('release', main, (line) => console.error(line));
