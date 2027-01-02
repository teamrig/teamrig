import type { ProgramRun } from '../package-guard/programs.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import type { SecretFinding } from './findings.ts';
import type { GitGrepSearch, GitPicks } from './git-picks.ts';
import { gitStartOf } from './git-start.ts';
import { fileOperands, gitGrepOperands, gitGrepRevisions } from './operands.ts';
import { BY_NAME, FROM_DISK, wordPath, type KeySource, type WordPlace, type WordReading } from './paths.ts';
import type { SecretRules } from './rules.ts';

/** Programs that print the content of the files they name, or of what they read on stdin. */
const PRINTERS: ReadonlySet<string> = new Set([
  'cat',
  'tac',
  'nl',
  'head',
  'tail',
  'less',
  'more',
  'most',
  'bat',
  'batcat',
  'grep',
  'egrep',
  'fgrep',
  'zgrep',
  'rg',
  'ag',
  'ack',
  'sed',
  'gsed',
  'awk',
  'gawk',
  'mawk',
  'nawk',
  'cut',
  'sort',
  'uniq',
  'paste',
  'join',
  'column',
  'fold',
  'fmt',
  'tr',
  'rev',
  'pr',
  'expand',
  'od',
  'xxd',
  'hexdump',
  'hd',
  'strings',
  'base64',
  'base32',
  'basenc',
  'jq',
  'yq',
  'gojq',
  'diff',
  'sdiff',
  'diff3',
  'comm',
  'iconv',
  'zcat',
  'dd',
  'type',
  'findstr',
  'get-content',
  'gc',
  'select-string',
  'sls',
  'import-csv',
  'ipcsv',
  'format-hex',
  'fhx',
]);

/** git subcommands that print what they name: a file at a revision (`HEAD:.env`) or its changes. */
const GIT_PRINTS = new Set(['show', 'diff', 'blame', 'annotate', 'grep', 'cat-file', 'difftool']);
/** git subcommands that print a file's changes only with a patch option. */
const GIT_LOGS = new Set(['log', 'whatchanged']);
const GIT_PATCH = /^(?:-p|-u|--patch(?:-with-stat|-with-raw)?|--word-diff(?:=.*)?|-L.*)$/;
/** git options before the subcommand that take the next word as their value. */
export const GIT_VALUED: ReadonlySet<string> = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);

/** A file every process's environment lives in, as a bash line names it. */
const ENVIRON = /^\/proc\/[^/]+\/environ$/;

/** True when the program prints the files it names, or its stdin. */
export function isPrinter(name: string): boolean {
  return PRINTERS.has(name);
}

/**
 * The secret files the program prints: the words it reads as files (not the script or pattern it takes first, see
 * {@link fileOperands}), and the file a `<` feeds it. A `git grep` pathspec that may name a secret by its text still
 * passes where `picks` lists every tracked file the search reads and none is a secret (T6785).
 */
export function fileFindings(run: ProgramRun, rules: SecretRules, picks: GitPicks): SecretFinding[] {
  if (run.name === 'git') {
    return gitFindings(run, rules, picks);
  }
  if (!isPrinter(run.name)) {
    return [];
  }
  // A bash word's wildcards that reach a printer are the shell's, which skips a leading dot.
  const reading: WordReading = { dotfiles: run.dialect !== 'bash', sets: 'bash' };
  return namedFindings([...fileOperands(run.name, run.args).flatMap(fileWords), ...stdinFiles(run)], run, rules, { reading, source: FROM_DISK });
}

/**
 * Git matches each path it is given as a pathspec, whose `*` takes a leading dot, in every shell: bash expands only an
 * unquoted word, and passes one that matches nothing on as written.
 */
const GIT_NAMED: Judging = { reading: { dotfiles: true, sets: 'bash' }, source: BY_NAME };

/** How a text's wildcards read, and where a `.pub.pem` file's text is read for the key check. */
interface Judging {
  readonly reading: WordReading;
  readonly source: KeySource;
}

/** The secret file each text may name, a relative one read from `dir`. */
function namedFindings(texts: readonly string[], run: ProgramRun, rules: SecretRules, { reading, source }: Judging, dir = run.dir): SecretFinding[] {
  const place: WordPlace = { dialect: run.dialect, dir, home: rules.home };
  return texts.flatMap((text): SecretFinding[] => {
    if (ENVIRON.test(text)) {
      return [{ kind: 'environment' }];
    }
    return rules.paths.mayName(wordPath(text, place), reading, source) ? [{ kind: 'file', path: text }] : [];
  });
}

/**
 * The secret files a git call prints, judged by name: it prints a revision, or a diff against one, not only the
 * working file the content check would read. The pathspecs of a `git grep` whose text may name a secret are dropped
 * when git lists the tracked files that search reads and none is a secret; the ask runs only then, so a line whose
 * text passes starts no git. Each is read from where git starts the subcommand: a `-C` the guard follows moves it
 * (git-start.ts); with any other option before the subcommand the search is not asked about.
 */
function gitFindings(run: ProgramRun, rules: SecretRules, picks: GitPicks): SecretFinding[] {
  const start = gitStartOf(run, rules.home);
  const dir = start?.dir ?? run.dir;
  const named = gitNamed(run.args, start !== undefined);
  const bySpec = namedFindings(named.pathspecs, run, rules, GIT_NAMED, dir);
  const settled = bySpec.length > 0 && named.search !== undefined && start !== undefined ? picks.files(start.dir, named.search) : undefined;
  const picksSecret = settled === undefined || settled.some((file) => rules.paths.listed(file, BY_NAME));
  return [...namedFindings(named.before, run, rules, GIT_NAMED, dir), ...(picksSecret ? bySpec : [])];
}

/** The texts a word may name a file by: the word, a `--file=x` option's value, `dd if=x`; never a bare option. */
function fileWords(word: ShellWord): string[] {
  const valued = /^(?:--?[\w-]+=|if=)(.+)$/.exec(word.text);
  if (valued !== null) {
    return [valued[1] ?? ''];
  }
  return word.text.startsWith('-') ? [] : [word.text];
}

/** The files the program reads on stdin through `<`. */
function stdinFiles(run: ProgramRun): string[] {
  return run.redirections.flatMap(({ operator, target }) => (/^0?<$/.test(operator) && target !== undefined ? [target.text] : []));
}

/** What a git call prints by name, split where git reads its words. */
interface GitNamed {
  /** The paths and `rev:path` files named before `--`. */
  readonly before: readonly string[];
  /** The pattern of each pathspec after `--`. */
  readonly pathspecs: readonly string[];
  /** For a `git grep` git can be asked about (see {@link grepSearchOf}): the search; else undefined. */
  readonly search: GitGrepSearch | undefined;
}

const NOTHING_NAMED: GitNamed = { before: [], pathspecs: [], search: undefined };

/**
 * What a git call prints by name: each path and `rev:path` of `show`, `diff`, `blame` and their kind, and those of
 * `log` with a patch option; after `--`, each pathspec's pattern, none for one that excludes. A diff with no path, or
 * a search, may print a tracked secret it never names: a gap. `followed` says the options before the subcommand are
 * ones the guard follows, so a `git grep`'s search can be asked about.
 */
function gitNamed(args: readonly ShellWord[], followed: boolean): GitNamed {
  const texts = args.map((arg) => arg.text);
  let index = 0;
  let literal = false;
  while (index < texts.length && (texts[index] ?? '').startsWith('-')) {
    literal ||= texts[index] === '--literal-pathspecs';
    index += GIT_VALUED.has(texts[index] ?? '') ? 2 : 1;
  }
  const subcommand = texts[index];
  const restWords = args.slice(index + 1);
  const rest = restWords.map((word) => word.text);
  const prints = subcommand !== undefined && (GIT_PRINTS.has(subcommand) || (GIT_LOGS.has(subcommand) && rest.some((text) => GIT_PATCH.test(text))));
  if (!prints) {
    return NOTHING_NAMED;
  }
  const named = subcommand === 'grep' ? gitGrepOperands(restWords).map((word) => word.text) : rest;
  const end = named.indexOf('--');
  const before = end === -1 ? named : named.slice(0, end);
  const pathspecs = end === -1 ? [] : named.slice(end + 1);
  return {
    before: before.filter((text) => !text.startsWith('-')).flatMap((text) => {
      const revision = /^(?![A-Za-z]:[\\/])[^:]*:(.+)$/.exec(text);
      return revision === null ? [text] : [revision[1] ?? ''];
    }),
    // After `--` git reads every word as a path, never a revision or an option.
    pathspecs: pathspecs.flatMap((text) => (literal ? [text] : pathspecPattern(text))),
    search: subcommand === 'grep' && followed && end !== -1 ? grepSearchOf(restWords, pathspecs) : undefined,
  };
}

/** `git grep` options under which an ask of ours could list fewer files than the line reads; any abbreviation counts. */
const GREP_UNSETTLED = ['--untracked', '--no-index', '--recurse-submodules'];

/**
 * The search a `git grep` (with only options the guard follows before it) runs, for git to list its files: its revisions, whether it
 * searches the index, and its pathspecs. Undefined where our ask could differ from the line's: an option that reads
 * untracked files, files outside the repository or submodules, or a revision holding `:` (a `rev:path` names a file,
 * not a tree). Any abbreviation of `--cached` counts as it, as git takes one.
 */
function grepSearchOf(args: readonly ShellWord[], pathspecs: readonly string[]): GitGrepSearch | undefined {
  const end = args.findIndex((word) => word.text === '--');
  const options = args.slice(0, end === -1 ? args.length : end).map((word) => word.text.split('=')[0] ?? '');
  const abbreviates = (option: string, long: string): boolean => option.length > 2 && long.startsWith(option);
  if (options.some((option) => GREP_UNSETTLED.some((long) => abbreviates(option, long)))) {
    return undefined;
  }
  const trees = gitGrepRevisions(args).map((word) => word.text);
  if (trees.some((tree) => tree.includes(':') || tree === '')) {
    return undefined;
  }
  return { trees, cached: options.some((option) => abbreviates(option, '--cached')), pathspecs };
}

/** Long pathspec magic: `:(top,icase)pattern`. */
const LONG_MAGIC = /^:\(([^)]*)\)(.*)$/s;
/** Short pathspec magic: `:` then any of `/`, `!`, `^`, then an optional `:` before the pattern. */
const SHORT_MAGIC = /^:([/!^]*):?(.*)$/s;

/**
 * The pattern a git pathspec names files by, its magic taken off; none for one that excludes (`:!x`, `:^x`,
 * `:(exclude)x`), as git never prints what it leaves out. A pattern that is empty names the whole tree.
 */
export function pathspecPattern(text: string): string[] {
  const long = LONG_MAGIC.exec(text);
  const short = long === null ? SHORT_MAGIC.exec(text) : null;
  const excludes =
    long !== null
      ? (long[1] ?? '')
          .split(',')
          .map((word) => word.trim())
          .includes('exclude')
      : /[!^]/.test(short?.[1] ?? '');
  if (excludes) {
    return [];
  }
  const pattern = long?.[2] ?? short?.[2] ?? text;
  return [pattern === '' ? '.' : pattern];
}
