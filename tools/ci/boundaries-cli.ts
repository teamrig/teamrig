import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { GIT_MERGE } from '../../src/merge/git.ts';
import { baselineText, compareCounts, heldBaseline, readBaseline, takeBase, type GitRunner } from '../lib/count-baseline.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { gitSyncIn } from '../lib/git.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { BASELINE_FILE, type SourceFile, boundaryCounts, boundaryFindings, findingLine, ruleCounts } from './boundaries.ts';

/** The folders whose TypeScript the boundaries hold. */
const FOLDERS = ['src', 'tools'] as const;
const BASELINE = 'tools/ci/boundaries.json';
const USAGE = 'usage: boundaries-cli.ts [--list] [--write] [--base <commit>] [--root <repo>]';

/** Whether a `/` path is a `.ts` file under one of `FOLDERS`. */
const isSourcePath = (path: string): boolean => path.endsWith('.ts') && FOLDERS.some((folder) => path.startsWith(`${folder}/`));

/** The `.ts` files under one folder of the repo, by their path from the repo root with `/` separators. */
function pathsUnder(root: string, folder: string): readonly string[] {
  const top = join(root, folder);
  if (!existsSync(top)) return [];
  return readdirSync(top, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

/** Every source file of the repo, sorted by its `/` path so each OS lists the findings in one order. */
function sourceFiles(root: string): readonly SourceFile[] {
  return FOLDERS.flatMap((folder) => [...pathsUnder(root, folder)].sort()).map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }));
}

/**
 * Every source file of the repo as commit `rev` holds it, read through one `git cat-file --batch`. Throws when `rev`
 * names no commit: a base commit CI failed to fetch fails the check rather than holding the counts to nothing.
 */
function sourceFilesAt(root: string, git: GitRunner, rev: string): readonly SourceFile[] {
  let listed: string;
  try {
    git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
    listed = git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', '--end-of-options', rev, '--', ...FOLDERS]);
  } catch (error) {
    throw new Error(`--base ${rev} names no commit in this repo`, { cause: error });
  }
  const paths = listed.split('\0').filter(isSourcePath).sort();
  const texts = GIT_MERGE.filesAt(root, rev, paths);
  if (texts === undefined) throw new Error(`git could not read the source files at ${rev}`);
  return [...texts].map(([path, text]) => ({ path, text }));
}

/** The commit a check is held to, and how its line names it. */
interface HeldBase {
  readonly rev: string;
  readonly name: string;
}

/**
 * Where this branch leaves the remote's default branch (`git merge-base HEAD origin/HEAD`), so a local check with no
 * --base holds a change to the counts measured on main, as CI does; undefined when the clone has no origin/HEAD or
 * shares no history with it (a fresh repo, a shallow clone), which falls back to the baseline file alone.
 */
function mainBase(git: GitRunner): HeldBase | undefined {
  let rev: string;
  try {
    rev = git(['merge-base', 'HEAD', 'origin/HEAD']).trim();
  } catch {
    return undefined;
  }
  return rev === '' ? undefined : { rev, name: `${rev.slice(0, 9)}, where HEAD leaves origin/HEAD` };
}

/**
 * Counts what crosses the layer boundaries of this repo (or `--root <repo>`), one line per rule, against the baseline
 * file, and fails when a count rose; `--list` prints each finding first, `--write` records the counts (a fall lowers
 * a baseline, a new rule adds one) and refuses a rise. `--base <commit>` measures each rule's count on that commit's
 * tree and holds the change to the lower of it and the baseline file (CI passes the base): no change has to record a
 * fall, so two changes that each lower a count never conflict over the file, and none can raise a count by raising it.
 * With no --base and no --write the base is where HEAD leaves origin/HEAD, so the local gate holds what CI holds.
 */
async function main(args: readonly string[]): Promise<number> {
  const { root, rest: rooted } = takeRoot(args);
  const { base: given, rest } = takeBase(rooted);
  const base = given === undefined ? undefined : { rev: given, name: given };
  const unknown = rest.filter((arg) => arg !== '--list' && arg !== '--write');
  if (unknown.length > 0) throw new Error(`unknown option ${unknown.join(' ')} (${USAGE})`);
  if (base !== undefined && rest.includes('--write')) throw new Error(`--base holds a check, --write records counts: give one (${USAGE})`);
  const findings = boundaryFindings(sourceFiles(root));
  if (rest.includes('--list')) {
    for (const finding of findings) console.log(findingLine(finding));
  }
  for (const line of boundaryCounts(findings)) console.log(`boundaries: ${line}`);
  const counts = ruleCounts(findings);
  const own = readBaseline(join(root, BASELINE), BASELINE_FILE.field);
  const git = gitSyncIn(root);
  const held = base ?? (rest.includes('--write') ? undefined : mainBase(git));
  const baseline = held === undefined ? own : heldBaseline(own, ruleCounts(boundaryFindings(sourceFilesAt(root, git, held.rev))));
  if (held !== undefined) console.log(`boundaries: each count held to the lower of ${BASELINE} and the count measured at ${held.name}`);
  const { rose, fell, gone } = compareCounts(counts, baseline);
  for (const { key, count, baseline: was } of rose) console.log(`boundaries: ${key} rose to ${count} from ${was}: run --list to see each finding`);
  if (rest.includes('--write')) {
    if (rose.some(({ key }) => baseline.has(key))) {
      console.log('boundaries: wrote nothing: a count never rises');
      return EXIT_FINDINGS;
    }
    writeFileSync(join(root, BASELINE), baselineText(BASELINE_FILE.comment, BASELINE_FILE.field, counts));
    console.log(`boundaries: wrote ${BASELINE}`);
    return EXIT_CLEAN;
  }
  // Held to a base, a fall needs no record: the next change is held to the count measured where this one lands.
  const hint = (what: string): string => (held === undefined ? `: run --write to ${what}` : '');
  for (const { key, count, baseline: was } of fell) console.log(`boundaries: ${key} fell to ${count} from ${was}${hint('lower its baseline')}`);
  for (const key of gone) console.log(`boundaries: ${key} is gone${hint('drop its baseline')}`);
  console.log('boundaries: a count may fall, never rise');
  return rose.length > 0 ? EXIT_FINDINGS : EXIT_CLEAN;
}

process.exitCode = await runMain('boundaries', () => main(process.argv.slice(2)), (line) => console.error(line));
