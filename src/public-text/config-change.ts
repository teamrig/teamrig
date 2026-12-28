import type { LineRuns, ProgramRun } from '../package-guard/programs.ts';
import { subcommandOf } from '../package-guard/runners.ts';
import { writesFile } from '../push-guard/held-reread.ts';
import { GIT_VALUED_OPTIONS } from '../push-guard/invocations.ts';
import type { Redirection } from '../push-guard/tokenizer.ts';

/** Tells by its text, and the folder it is named from, whether a word names a file the check looks for. */
type Names = (text: string, dir: string | undefined) => boolean;

/**
 * Whether what a line runs may change git's config other than through `git config` and the like, for the public-text
 * check (#3599 slice 2a): by a file git reads, which a program or a redirection may write, or by commands the check
 * cannot read, which the line's own shell runs.
 */
export function mayChangeGitConfig(runs: LineRuns): boolean {
  return (
    runs.unreadEvals.length > 0 ||
    runs.shellScripts.length > 0 ||
    runs.programs.some(({ name, dialect }) => dialect === 'bash' && (name === 'source' || name === '.')) ||
    mayWrite(runs, (text, dir) => CONFIG_FILE.test(text) || (dir !== undefined && CONFIG_FILE.test(`${dir}/${text}`)) || inGitFolder(text, dir))
  );
}

/** True when what a line runs may write a file under a `.git` folder, its refs among them, other than through git. */
export function mayWriteGitFolder(runs: LineRuns): boolean {
  return mayWrite(runs, inGitFolder);
}

/** True when a program or a redirection of `runs` may write a file that `names` picks. */
function mayWrite(runs: LineRuns, names: Names): boolean {
  const into = (redirections: readonly Redirection[], dir: string | undefined): boolean =>
    redirections.some((redirection) => writesFile(redirection) && names(redirection.target?.text ?? '', dir));
  return (
    runs.programs.some((run) => writesNamed(run, names) || into(run.redirections, run.dir)) ||
    runs.opaque.some((run) => run.args.some((word) => names(word.text, undefined))) ||
    [...runs.bare.map((run) => run.redirections), runs.loneRedirections].some((redirections) => into(redirections, undefined))
  );
}

/** Programs that write no file they name, but for the words of {@link WRITING_WORDS}. */
const READERS: ReadonlySet<string> = new Set([
  ...['cat', 'bat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'ls', 'stat', 'file', 'wc', 'diff', 'echo', 'printf', 'test', '[', '[[', 'gh'],
  ...['type', 'dir', 'gc', 'get-content', 'select-string', 'test-path', 'write-output', 'write-host'],
]);
/** Git commands that write no file of the working tree they name, or whose words are messages and names of refs. */
const GIT_READERS: ReadonlySet<string> = new Set([
  ...['add', 'commit', 'tag', 'branch', 'push', 'fetch', 'pull', 'switch', 'merge', 'rebase', 'status', 'log', 'diff', 'show', 'blame', 'grep'],
  ...['ls-files', 'rev-parse', 'cat-file', 'check-ignore'],
]);
/** The words with which a program that else only reads writes a file, long options cut short included. */
const WRITING_WORDS: ReadonlyMap<string, RegExp> = new Map([
  ['less', /^-(?:[^-]*o|-lo)/i],
  ['git', /^--ou/],
  ['gh', /^(?:download|clone|cp|read-file|install|update)$/],
]);

/** True for a program that names a file `names` picks, unless it is known to only read what it names. */
function writesNamed({ name, args, stdin, dir }: ProgramRun, names: Names): boolean {
  const reader = name === 'git' ? GIT_READERS.has(subcommandOf(args, GIT_VALUED_OPTIONS).name ?? '') : READERS.has(name);
  const reads = reader && !args.some((word) => WRITING_WORDS.get(name)?.test(word.text));
  return !reads && [...args, ...(stdin === undefined ? [] : [stdin])].some((word) => names(word.text, dir));
}

/** The names of git's config files outside a `.git` folder, or named from one. */
const CONFIG_FILE = /(?:^|[^\w-])gitconfig|config\.worktree|(?:^|[^\w-])git[\\/]+config(?![\w-]|\.\w)/i;
/** A path into a `.git` folder or a bare repository's `x.git`, or a `.git` by itself, which an option's letter may precede. */
const GIT_FOLDER = /\.git[\\/]|(?:^(?:-\w+)?|[^\w.-])\.git(?![\w.-])/i;

/** True when `text`, or the path it names from `dir`, is in a git folder or is one. */
function inGitFolder(text: string, dir: string | undefined): boolean {
  return GIT_FOLDER.test(text) || (dir !== undefined && GIT_FOLDER.test(`${dir}/`));
}
