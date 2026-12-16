import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { gitSyncIn } from '../lib/git.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { type TextFile, castHitLine, castHits, isTypeScriptPath } from './casts.ts';

const USAGE = 'usage: casts-cli.ts [--root <repo>]';

/**
 * The TypeScript files git holds or would add in the repo, sorted by their `/` path so each OS lists the hits in one
 * order: an ignored file, such as the built dist, is no code the repo holds.
 */
function repoFiles(root: string): readonly TextFile[] {
  // A tracked file deleted on disk is listed until the deletion is staged: it holds no code to read.
  const listed = gitSyncIn(root)(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .split('\0')
    .filter((path) => isTypeScriptPath(path) && existsSync(join(root, path)));
  return [...new Set(listed)].sort().map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }));
}

/**
 * Checks every TypeScript file of this repo (or `--root <repo>`) for a cast, a non-null assertion or `any`, and fails
 * on any: zero tolerance, with no baseline, since a type guard proves what each of them only claims.
 */
function main(args: readonly string[]): number {
  const { root, rest } = takeRoot(args);
  if (rest.length > 0) throw new Error(`unknown option ${rest.join(' ')} (${USAGE})`);
  const files = repoFiles(root);
  const hits = castHits(files);
  for (const hit of hits) console.log(castHitLine(hit));
  console.log(`casts: ${hits.length} casts, non-null assertions or any in ${files.length} TypeScript files; narrow with a type guard (as const and satisfies pass)`);
  return hits.length > 0 ? EXIT_FINDINGS : EXIT_CLEAN;
}

process.exitCode = await runMain('casts', () => Promise.resolve(main(process.argv.slice(2))), (line) => console.error(line));
