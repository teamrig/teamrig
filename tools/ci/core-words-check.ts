import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { baselineFor, baselineText, compareCounts, takeBase } from '../lib/count-baseline.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { type SourceFile, fileCounts, hitLine, isCoreFile, wordHits } from './core-words.ts';

/** What sets one core word check apart: its name, its baseline, the folders it skips, its words and its lines. */
export interface CoreWordCheck {
  /** The check's name, which starts each line it prints: `host-words`. */
  readonly name: string;
  /** Its baseline file from the repo root. */
  readonly baseline: string;
  /** The field of the baseline that holds its counts, and the comment the file opens with. */
  readonly baselineFile: { readonly field: string; readonly comment: string };
  /** The folders (or files) that may name its products. */
  readonly ownFolders: readonly string[];
  /** The kind of product it counts, as its lines say it: `host` gives `host words` and `names no host now`. */
  readonly kind: string;
  /** What a rise asks of the change that made it. */
  readonly riseHint: string;
  /** Its words, read from the adapters' declarations. */
  readonly words: () => Promise<readonly string[]>;
}

/** The core files of the repo, sorted by their `/` path so each OS lists the hits in one order. */
function coreFiles(root: string, ownFolders: readonly string[]): readonly SourceFile[] {
  const top = join(root, 'src');
  if (!existsSync(top)) return [];
  return readdirSync(top, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((path) => isCoreFile(path, ownFolders))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }));
}

/**
 * Counts the check's words in the code of each core file of this repo (or `--root <repo>`) against its baseline file
 * and fails when a count rose, a file the baseline lacks counting from 0; `--list` prints each hit first, `--write`
 * records the counts (a fall lowers a baseline, a file at none leaves it) and refuses a rise. `--base <commit>` holds
 * each count to the lower of the baseline file and that commit's copy, so a change cannot raise a count by raising its
 * own baseline (CI passes the base).
 */
export async function runCoreWordCheck(check: CoreWordCheck, args: readonly string[]): Promise<number> {
  const { name, baseline: file, kind } = check;
  const usage = `usage: ${name}-cli.ts [--list] [--write] [--base <commit>] [--root <repo>]`;
  const { root, rest: rooted } = takeRoot(args);
  const { base, rest } = takeBase(rooted);
  const unknown = rest.filter((arg) => arg !== '--list' && arg !== '--write');
  if (unknown.length > 0) throw new Error(`unknown option ${unknown.join(' ')} (${usage})`);
  if (base !== undefined && rest.includes('--write')) throw new Error(`--base holds a check, --write records counts: give one (${usage})`);
  const files = coreFiles(root, check.ownFolders);
  const hits = wordHits(files, await check.words(), check.ownFolders);
  if (rest.includes('--list')) {
    for (const hit of hits) console.log(hitLine(hit));
  }
  const counts = fileCounts(hits);
  const baseline = baselineFor(root, file, check.baselineFile.field, base);
  if (base !== undefined) console.log(`${name}: each count held to the lower of ${file} and its copy at ${base}`);
  const { rose, fell, gone } = compareCounts(counts, baseline);
  for (const { key: path, count, baseline: was } of rose) console.log(`${name}: ${path} rose to ${count} from ${was}: ${check.riseHint}`);
  if (rest.includes('--write')) {
    // Only the first write, with no baseline file yet, seeds the list; after it a file joins only by its own change.
    if (rose.length > 0 && existsSync(join(root, file))) {
      console.log(`${name}: wrote nothing: a count never rises, and a file not listed may name no ${kind}`);
      return EXIT_FINDINGS;
    }
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), baselineText(check.baselineFile.comment, check.baselineFile.field, counts));
    console.log(`${name}: wrote ${file}`);
    return EXIT_CLEAN;
  }
  for (const { key: path, count, baseline: was } of fell) console.log(`${name}: ${path} fell to ${count} from ${was}: run --write to lower its baseline`);
  for (const path of gone) console.log(`${name}: ${path} names no ${kind} now: run --write to drop its baseline`);
  console.log(`${name}: ${hits.length} ${kind} words in ${counts.size} of ${files.length} core files; a count may fall, never rise`);
  return rose.length > 0 ? EXIT_FINDINGS : EXIT_CLEAN;
}
