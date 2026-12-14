import { join } from 'node:path';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { readRegularFile } from '../lib/files.ts';
import { gitSyncIn } from '../lib/git.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { isBinary } from '../scrub/sources.ts';
import { type TextFile, hitLine, invisibleHits } from './invisible-chars.ts';

const USAGE = 'usage: invisible-chars-cli.ts [--root <repo>]';

/**
 * The text files git holds or would add in the repo, sorted by their `/` path so each OS lists the hits in one order.
 * A file with a NUL byte near its start is binary, an image or a font, and is passed over; so is a path git lists that
 * is no file on disk, one deleted and not yet committed or a submodule, and a symbolic link, whose target may lie
 * outside the repo (git holds a link as its target's path, not as text a reader sees).
 */
function repoFiles(root: string): readonly TextFile[] {
  const listed = gitSyncIn(root)(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .split('\0')
    .filter((path) => path !== '');
  return [...new Set(listed)].sort().flatMap((path) => {
    const bytes = readRegularFile(join(root, path));
    return bytes === undefined || isBinary(bytes) ? [] : [{ path, text: bytes.toString('utf8') }];
  });
}

/**
 * Checks every text file of this repo (or `--root <repo>`) for a raw invisible character and fails on any: zero
 * tolerance, with no baseline, since a file that needs one spells its escape.
 */
function main(args: readonly string[]): number {
  const { root, rest } = takeRoot(args);
  if (rest.length > 0) throw new Error(`unknown option ${rest.join(' ')} (${USAGE})`);
  const files = repoFiles(root);
  const hits = invisibleHits(files);
  for (const hit of hits) console.log(hitLine(hit));
  console.log(`invisible-chars: ${hits.length} raw invisible characters in ${files.length} text files; spell each as its escape, which a reader sees`);
  return hits.length > 0 ? EXIT_FINDINGS : EXIT_CLEAN;
}

process.exitCode = await runMain('invisible-chars', () => Promise.resolve(main(process.argv.slice(2))), (line) => console.error(line));
