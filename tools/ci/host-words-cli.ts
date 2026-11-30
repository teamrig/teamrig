import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { baselineFor, baselineText, compareCounts, takeBase } from '../lib/count-baseline.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { BASELINE_FILE, type SourceFile, fileCounts, hitLine, hostHits, hostWords, isCoreFile } from './host-words.ts';

const BASELINE = 'tools/ci/host-words.json';
const USAGE = 'usage: host-words-cli.ts [--list] [--write] [--base <commit>] [--root <repo>]';

/** The core files of the repo, sorted by their `/` path so each OS lists the hits in one order. */
function coreFiles(root: string): readonly SourceFile[] {
  const top = join(root, 'src');
  if (!existsSync(top)) return [];
  return readdirSync(top, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter(isCoreFile)
    .sort()
    .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }));
}

/**
 * Counts the host words in the code of each core file of this repo (or `--root <repo>`) against the baseline file and
 * fails when a count rose, a file the baseline lacks counting from 0; `--list` prints each hit first, `--write`
 * records the counts (a fall lowers a baseline, a file at none leaves it) and refuses a rise. `--base <commit>` holds
 * each count to the lower of the baseline file and that commit's copy, so a change cannot raise a count by raising
 * its own baseline (CI passes the base).
 */
async function main(args: readonly string[]): Promise<number> {
  const { root, rest: rooted } = takeRoot(args);
  const { base, rest } = takeBase(rooted);
  const unknown = rest.filter((arg) => arg !== '--list' && arg !== '--write');
  if (unknown.length > 0) throw new Error(`unknown option ${unknown.join(' ')} (${USAGE})`);
  if (base !== undefined && rest.includes('--write')) throw new Error(`--base holds a check, --write records counts: give one (${USAGE})`);
  const files = coreFiles(root);
  const hits = hostHits(files, hostWords(await readDeclarations()));
  if (rest.includes('--list')) {
    for (const hit of hits) console.log(hitLine(hit));
  }
  const counts = fileCounts(hits);
  const baseline = baselineFor(root, BASELINE, BASELINE_FILE.field, base);
  if (base !== undefined) console.log(`host-words: each count held to the lower of ${BASELINE} and its copy at ${base}`);
  const { rose, fell, gone } = compareCounts(counts, baseline);
  for (const { key: path, count, baseline: was } of rose) console.log(`host-words: ${path} rose to ${count} from ${was}: ask the host port, and let the adapter name the host`);
  if (rest.includes('--write')) {
    // Only the first write, with no baseline file yet, seeds the list; after it a file joins only by its own change.
    if (rose.length > 0 && existsSync(join(root, BASELINE))) {
      console.log('host-words: wrote nothing: a count never rises, and a file not listed may name no host');
      return EXIT_FINDINGS;
    }
    mkdirSync(dirname(join(root, BASELINE)), { recursive: true });
    writeFileSync(join(root, BASELINE),baselineText(BASELINE_FILE.comment, BASELINE_FILE.field, counts));
    console.log(`host-words: wrote ${BASELINE}`);
    return EXIT_CLEAN;
  }
  for (const { key: path, count, baseline: was } of fell) console.log(`host-words: ${path} fell to ${count} from ${was}: run --write to lower its baseline`);
  for (const path of gone) console.log(`host-words: ${path} names no host now: run --write to drop its baseline`);
  console.log(`host-words: ${hits.length} host words in ${counts.size} of ${files.length} core files; a count may fall, never rise`);
  return rose.length > 0 ? EXIT_FINDINGS : EXIT_CLEAN;
}

process.exitCode = await runMain('host-words', () => main(process.argv.slice(2)), (line) => console.error(line));
