import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { gitSyncIn } from '../lib/git.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { GLOSSARY, type TextFile, hitLine, isTermFile, termHits, termNames, termRules } from './term-words.ts';

const USAGE = 'usage: term-words-cli.ts [--root <repo>]';

/**
 * The files git holds or would add in the repo, sorted by their `/` path so each OS lists the hits in one order: an
 * ignored file, such as the built dist, is no text a person reads in the repo.
 */
function repoFiles(root: string): readonly TextFile[] {
  return gitSyncIn(root)(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .split('\0')
    .filter(isTermFile)
    .sort()
    .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }));
}

/**
 * Checks the words for teamrig's parts in this repo (or `--root <repo>`) and fails on any wrong pairing, such as an
 * outside service named as an adapter: each word keeps the one meaning docs/glossary.md gives it.
 */
async function main(args: readonly string[]): Promise<number> {
  const { root, rest } = takeRoot(args);
  if (rest.length > 0) throw new Error(`unknown option ${rest.join(' ')} (${USAGE})`);
  const files = repoFiles(root);
  const hits = termHits(files, termRules(termNames(await readDeclarations())));
  for (const hit of hits) console.log(hitLine(hit));
  console.log(`term-words: ${hits.length} wrong pairings in ${files.length} files; each part word keeps its one meaning (${GLOSSARY})`);
  return hits.length > 0 ? EXIT_FINDINGS : EXIT_CLEAN;
}

process.exitCode = await runMain('term-words', () => main(process.argv.slice(2)), (line) => console.error(line));
