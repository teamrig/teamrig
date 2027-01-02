import { contentOf, lined, uneven, Unreadable, wideLabel, type ObjectReads } from './object-reads.ts';

/**
 * The lines and names that commits add to their files, for the public-text check (#3599 slice 2a). They are read from
 * git's own diff, by the counts each hunk gives and never by how a line starts, as a line may look like any of git's.
 */

/** A text the files of a commit gain: the lines of one hunk, or the path of a file that is new there. */
export interface AddedText {
  readonly where: 'file' | 'path';
  readonly text: string;
}

/**
 * `--always` gives a commit with no change its place too, so each one asked for is seen in the answer. A deleted file
 * is named without its lines, which are no text of the push.
 */
const DIFF = ['diff-tree', '--stdin', '-r', '--root', '--always', '-p', '-U0', '-a', '-M', '-D', '--full-index', '--raw', '-z', '--no-ext-diff', '--no-textconv'];
/** Not an id, so git writes the line back as it came: an answer that ends with it is a whole one. */
const END = 'end\n';
const SUBMODULE = '160000';
const NO_OBJECT = /^0+$/;

/** One file of a commit, by git's raw line. Its path is in bytes, one per character. */
interface FileRow {
  readonly parents: number;
  readonly id: string;
  readonly mode: string;
  /** One letter for each parent. */
  readonly status: string;
  readonly path: string;
}

/** The lines of one hunk that no parent has, each with its number in the new file. */
type Hunk = readonly { readonly at: number; readonly text: string }[];

/** One file of the patch, known by the ids of its content. */
interface FileDiff {
  readonly from: readonly string[];
  readonly id: string;
  /** Git gave no lines, as this side or a parent's holds NUL bytes: it does so for merges only. */
  readonly binary: boolean;
  readonly hunks: readonly Hunk[];
}

interface CommitDiff {
  readonly commit: string;
  readonly rows: readonly FileRow[];
  readonly files: readonly FileDiff[];
}

/** Steps through an answer of git, one byte per character. */
class Steps {
  private at = 0;
  private readonly out: string;

  constructor(out: string) {
    this.out = out;
  }

  /** Whether `text` is all that is left. */
  endsWith(text: string): boolean {
    return this.sees(text) && this.at + text.length === this.out.length;
  }

  sees(start: string): boolean {
    return this.out.startsWith(start, this.at);
  }

  /** What stands before the next `mark`, which is stepped over too. */
  until(mark: '\n' | '\0'): string {
    const end = this.out.indexOf(mark, this.at);
    if (end < 0) {
      throw uneven();
    }
    const text = this.out.slice(this.at, end);
    this.at = end + 1;
    return text;
  }
}

function rowOf(steps: Steps): FileRow {
  const [, marks = '', modes = '', ids = '', status = ''] = /^(:+)((?:[0-7]{6} )+)((?:[0-9a-f]+ )+)([A-Z]+)\d*$/.exec(steps.until('\0')) ?? [];
  const parents = marks.length;
  const [mode, id] = [modes.trim().split(' ')[parents], ids.trim().split(' ')[parents]];
  if (parents === 0 || mode === undefined || id === undefined || status.length !== parents) {
    throw uneven();
  }
  // Only the row of a plain commit also names where a file came from.
  if (parents === 1 && /[RC]/.test(status)) {
    steps.until('\0');
  }
  return { parents, id, mode, status, path: steps.until('\0') };
}

function hunkOf(steps: Steps): Hunk {
  const [, marks = '', olds = '', start = '', count = '1'] = /^@(@+)((?: -\d+(?:,\d+)?)+) \+(\d+)(?:,(\d+))? @@/.exec(steps.until('\n')) ?? [];
  // The lines still to come, of each parent and of the new file.
  const old = [...olds.matchAll(/-\d+(?:,(\d+))?/g)].map(([, lines = '1']) => Number(lines));
  let left = Number(count);
  let at = Number(start);
  if (old.length === 0 || old.length !== marks.length) {
    throw uneven();
  }
  const added: { at: number; text: string }[] = [];
  while (left > 0 || old.some((lines) => lines > 0)) {
    const line = steps.until('\n');
    const signs = line.slice(0, old.length);
    const removed = signs.includes('-');
    if (signs.length !== old.length || !(removed ? /^[- ]+$/ : /^[+ ]+$/).test(signs)) {
      throw uneven();
    }
    old.forEach((lines, index) => {
      old[index] = lines - (signs[index] === (removed ? '-' : ' ') ? 1 : 0);
    });
    if (!removed) {
      if (!signs.includes(' ')) {
        added.push({ at, text: line.slice(old.length) });
      }
      at += 1;
      left -= 1;
    }
    // Git's word that the file ends without a line break.
    if (steps.sees('\\ ')) {
      steps.until('\n');
    }
  }
  if (left < 0 || old.some((lines) => lines < 0)) {
    throw uneven();
  }
  return added;
}

/** The lines git writes between a file's first line and its hunks. */
const HEADERS = ['index ', 'mode ', 'old mode ', 'new mode ', 'new file mode ', 'deleted file mode ', 'similarity index ', 'dissimilarity index ', 'rename ', 'copy ', '--- ', '+++ ', 'Binary files '];

function fileOf(steps: Steps): FileDiff {
  steps.until('\n');
  let ids: RegExpExecArray | null = null;
  let binary = false;
  while (HEADERS.some((header) => steps.sees(header))) {
    const line = steps.until('\n');
    ids = /^index ([0-9a-f,]+)\.\.([0-9a-f]+)(?: \d+)?$/.exec(line) ?? ids;
    binary ||= line.startsWith('Binary files ');
  }
  const hunks: Hunk[] = [];
  while (steps.sees('@@')) {
    hunks.push(hunkOf(steps));
  }
  const [, from = '', id = ''] = ids ?? [];
  // A file that only moved or changed its mode has no ids, and no lines either.
  if (id === '' && (binary || hunks.length > 0)) {
    throw uneven();
  }
  return { from: from.split(','), id, binary, hunks };
}

/** What each of `commits` changes; with `path`, what one merge changes there against each of its parents in turn. */
async function diffsOf(reads: ObjectReads, commits: readonly string[], path?: string): Promise<readonly CommitDiff[]> {
  const args = path === undefined ? [...DIFF, '-c'] : ['--literal-pathspecs', ...DIFF, '-m', '--', path];
  const steps = new Steps((await reads.ask(args, lined(commits) + END)).toString('latin1'));
  const diffs: CommitDiff[] = [];
  while (!steps.endsWith(END)) {
    const commit = steps.until('\0');
    const rows: FileRow[] = [];
    while (steps.sees(':')) {
      rows.push(rowOf(steps));
    }
    if (rows.length > 0 && steps.until('\0') !== '') {
      throw uneven();
    }
    const files: FileDiff[] = [];
    while (steps.sees('diff --')) {
      files.push(fileOf(steps));
    }
    // A file that became a link, or the other way round, is written as two. A merge may leave out one with no new line.
    const plain = rows.every(({ parents }) => parents === 1);
    const most = rows.length + rows.filter(({ status }) => plain && status === 'T').length;
    if (plain ? files.length !== most : files.length > most) {
      throw uneven();
    }
    diffs.push({ commit, rows, files });
  }
  return diffs;
}

const utf8 = (text: string): string => Buffer.from(text, 'latin1').toString('utf8');
const hunkText = (hunk: Hunk): string => utf8(hunk.map(({ text }) => text).join('\n'));

/** The hunks of a merge's file that git gives no lines for: a line counts when it is an added one against every parent. */
async function mergedHunks({ commit, rows }: CommitDiff, { from, id }: FileDiff, reads: ObjectReads): Promise<readonly Hunk[]> {
  const found: (readonly Hunk[])[] = [];
  for (const { path: bytes } of rows.filter((row) => row.id === id)) {
    const path = utf8(bytes);
    if (Buffer.from(path).toString('latin1') !== bytes) {
      throw new Unreadable('a merge changes a file whose name is not UTF-8');
    }
    const sides = (await diffsOf(reads, [commit], path)).map(({ files }) => files.filter((file) => file.id === id && !file.binary).flatMap(({ hunks }) => hunks));
    if (sides.length !== from.length) {
      throw uneven();
    }
    const [first = [], ...others] = sides;
    const numbers = others.map((hunks) => new Set(hunks.flatMap((hunk) => hunk.map(({ at }) => at))));
    found.push(first.map((hunk) => hunk.filter(({ at }) => numbers.every((added) => added.has(at)))));
  }
  return found.flat();
}

/** The lines of `text` that none of `olds` has, those that stand together as one text. */
function newLines(text: string, olds: readonly string[]): readonly string[] {
  const known = new Set(olds.flatMap((old) => old.split(/\r?\n/)));
  const runs: string[][] = [[]];
  for (const line of text.replace(/\r?\n$/, '').split(/\r?\n/)) {
    if (known.has(line)) {
      runs.push([]);
    } else {
      runs.at(-1)?.push(line);
    }
  }
  return runs.map((run) => run.join('\n'));
}

/** Every line and every new path the commits add, each merge's own only: what no parent of it has. */
export async function addedTexts(commits: readonly string[], reads: ObjectReads): Promise<readonly AddedText[]> {
  const diffs = commits.length === 0 ? [] : await diffsOf(reads, commits);
  if (diffs.length !== commits.length || diffs.some(({ commit }, index) => commit !== commits[index])) {
    throw uneven();
  }
  const paths = diffs.flatMap(({ rows }) => rows.filter(({ status }) => /^[ACR]+$/.test(status)).map(({ path }) => utf8(path)));
  // A list for each file: one file may have more hunks than a call takes arguments.
  const texts: (readonly string[])[] = [];
  /** Files whose lines alone do not say what they are. */
  const unclear: { readonly diff: CommitDiff; readonly file: FileDiff }[] = [];
  for (const diff of diffs) {
    const submodules = new Set(diff.rows.filter(({ mode }) => mode === SUBMODULE).map(({ id }) => id));
    for (const file of diff.files.filter(({ id }) => id !== '' && !NO_OBJECT.test(id) && !submodules.has(id))) {
      const first = file.hunks[0]?.[0];
      const marked = wideLabel(Buffer.from(first?.text.slice(0, 2) ?? '', 'latin1')) !== undefined;
      const nul = file.hunks.some((hunk) => hunk.some(({ text }) => text.includes('\0')));
      // The start of the file is among its lines: with NUL bytes and no mark it is no text, and is not read once more.
      const noText = nul && !marked && first?.at === 1;
      if (file.binary || marked || (nul && !noText)) {
        unclear.push({ diff, file });
      } else if (!noText) {
        texts.push(file.hunks.map(hunkText));
      }
    }
  }
  const contents = await reads.objects(unclear.map(({ file }) => file.id));
  for (const [index, { diff, file }] of unclear.entries()) {
    const bytes = contents[index] ?? Buffer.alloc(0);
    const text = contentOf(bytes);
    if (text !== undefined && wideLabel(bytes) !== undefined) {
      const olds = await reads.objects(file.from.filter((id) => !NO_OBJECT.test(id)));
      texts.push(newLines(text, olds.map((old) => contentOf(old) ?? '')));
    } else if (text !== undefined) {
      texts.push((file.binary ? await mergedHunks(diff, file, reads) : file.hunks).map(hunkText));
    }
  }
  return [...paths.map((text): AddedText => ({ where: 'path', text })), ...texts.flat().map((text): AddedText => ({ where: 'file', text }))];
}
