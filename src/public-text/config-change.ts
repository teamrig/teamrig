import type { LineRuns, ProgramRun } from '../package-guard/programs.ts';
import { subcommandOf } from '../package-guard/runners.ts';
import { writesFile } from '../push-guard/held-reread.ts';
import { GIT_VALUED_OPTIONS } from '../push-guard/invocations.ts';
import { globs, type Redirection, type ShellWord } from '../push-guard/tokenizer.ts';

/** Tells by its text, and the folder it is named from, whether a word names a file the check looks for. */
type Names = (word: ShellWord, dir: string | undefined) => boolean;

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
    runsUnendedScript(runs) ||
    mayWrite(runs, (word, dir) => CONFIG_FILE.test(word.text) || (dir !== undefined && CONFIG_FILE.test(`${dir}/${word.text}`)) || inGitFolder(word, dir))
  );
}

/** A path to a file with no ending, but for one from the root, as programs have, or in the folder of a package's programs. */
const UNENDED_PATH = /^(?!\/).*(?<![\\/]\.bin)[\\/][^\\/.]+$/;
/** The words with which PowerShell or cmd runs a script in its own process. */
const SCRIPT_LEADS: ReadonlySet<string> = new Set(['.', '&', 'call']);

/**
 * True when PowerShell or cmd may run a script of its own named without its ending, which each of them finds: a path, or
 * the name of a wrapper with nothing to run (`call env`). Any other name alone reads as the program it may as well be.
 */
function runsUnendedScript({ programs, bare }: LineRuns): boolean {
  const named = bare.map(({ words, dialect }) => {
    // `if exist x call env`: the word may stand behind others.
    const lead = words.findIndex((word) => SCRIPT_LEADS.has(word.text.toLowerCase()));
    return { dialect, text: words[lead + 1]?.text ?? '', led: lead !== -1 };
  });
  const paths = programs.map(({ program, dialect }) => ({ dialect, text: program.text, led: false }));
  return [...named, ...paths].some(({ dialect, text, led }) => dialect !== 'bash' && (UNENDED_PATH.test(text) || (led && /^[\w-]+$/.test(text))));
}

/** True when what a line runs may write a file under a `.git` folder, its refs among them, other than through git. */
export function mayWriteGitFolder(runs: LineRuns): boolean {
  return mayWrite(runs, inGitFolder);
}

/** True when a program or a redirection of `runs` may write a file that `names` picks. */
function mayWrite(runs: LineRuns, names: Names): boolean {
  const into = (redirections: readonly Redirection[], dir: string | undefined): boolean =>
    redirections.some((redirection) => redirection.target !== undefined && writesFile(redirection) && names(redirection.target, dir));
  return (
    runs.programs.some((run) => writesNamed(run, names) || into(run.redirections, run.dir)) ||
    runs.opaque.some((run) => run.args.some((word) => names(word, undefined))) ||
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
  return !reads && [...args, ...(stdin === undefined ? [] : [stdin])].some((word) => names(word, dir));
}

/** The names of git's config files outside a `.git` folder, or named from one. */
const CONFIG_FILE = /(?:^|[^\w-])gitconfig|config\.worktree|(?:^|[^\w-])git[\\/]+config(?![\w-]|\.\w)/i;
/** A path into a `.git` folder or a bare repository's `x.git`, or a `.git` by itself, which an option's letter may precede. */
const GIT_FOLDER = /\.git[\\/]|(?:^(?:-\w+)?|[^\w.-])\.git(?![\w.-])/i;

/** A folder only known when the line runs that is a git folder by the name of its variable, or by the git command that tells it. */
const TOLD_FOLDER = /GIT_?(?:COMMON_?)?DIR|--(?:absolute-)?git-(?:common-dir|dir|path)/i;
/**
 * A path that ends in a file or a folder every git folder holds, in any case, as some disks do not tell cases apart.
 * What follows a folder of refs may hold a line break, so the first such folder decides and a long word is read once.
 */
const HELD_FILE = /[\\/](?:config|(?:[A-Z]+_)?HEAD|packed-refs|refs|refs[\\/](?:heads|remotes|tags)(?:[\\/].*)?)$/is;

/** True when `word`, or the path it names from `dir`, is in a git folder or is one, or may be once the line runs. */
function inGitFolder(word: ShellWord, dir: string | undefined): boolean {
  const { text, dynamic } = word;
  // PowerShell and cmd leave a glob to the command, which may fit it to names itself, quoted or not.
  const open = dynamic || globs(word) || (word.parts === undefined && /[*?[]/.test(text));
  return GIT_FOLDER.test(text) || (dir !== undefined && GIT_FOLDER.test(`${dir}/`)) || (open && (HELD_FILE.test(text) || (dynamic && TOLD_FOLDER.test(text)) || globText(word).split(/[\\/]/).some(fitsGitFolder)));
}

/** The word as its shell reads a glob in it: in bash a quoted `*`, `?` or `[` is only itself, so a `_` stands for it. */
function globText({ text, parts }: ShellWord): string {
  return parts?.map((part) => (part.kind === 'variable' ? `$${part.name}` : part.quoted ? part.text.replace(/[*?[]/g, '_') : part.text)).join('') ?? text;
}

/** True when `segment` of a glob fits `.git`; a glob fits a name with a dot in front only when it starts with one. */
function fitsGitFolder(segment: string): boolean {
  if (!segment.startsWith('.') || !/[*?[]/.test(segment)) {
    return false;
  }
  const glob = segment.replace(/\[[^\]]*(?:\]+|$)|\?/g, '\0').replace(/\*+/g, '*');
  // Each character but `*` stands for one of the name: a longer glob cannot fit, and makes no pattern.
  if (glob.replaceAll('*', '').length > '.git'.length) {
    return false;
  }
  const pattern = glob.replace(/[\\^$.|+(){}[\]]/g, String.raw`\$&`);
  return new RegExp(`^${pattern.replaceAll('\0', '.').replaceAll('*', '.*')}$`).test('.git');
}
