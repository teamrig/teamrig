import { configWrite, HOOKS_PATH_KEY, type GitInvocation } from './invocations.ts';
import { globs, type ShellWord } from './tokenizer.ts';

/** What turns one git command's hooks off, as written. */
interface Skip {
  /**
   * What turns the hooks off, such as `--no-verify`, `-n`, `HUSKY=0` or `-c core.hooksPath=/dev/null`; for a doubt,
   * the word only known when it runs, such as `$FLAGS`.
   */
  readonly by: string;
  /**
   * True when nothing written turns the hooks off, but a word only known when it runs may: one git may read as an
   * option (`git commit -m fix $FLAGS`), or an option's value the shell may split into several words or drop, so that
   * git reads another word in its place. False for a skip written out.
   */
  readonly doubt: boolean;
}

/** A git command a line runs, or may run, without the repository's hooks, and what in it turns them off. */
export interface HookSkip extends Skip {
  readonly dir: string | undefined;
  /** The git command, such as `commit`. */
  readonly subcommand: string;
}

/** How one hooked git command reads its options, so a value such as `-m "-n"` is never taken for a skip. */
interface OptionSpec {
  /** True where `-n` is `--no-verify` (commit, am); elsewhere it means something else (push's dry run, merge's no-stat). */
  readonly shortSkips: boolean;
  /** Short options that take a value: the rest of their cluster (`-mmsg`) or else the next word (`-m msg`). */
  readonly valuedShorts: string;
  /** Short options whose value, if any, is the rest of their cluster (`-S<key>`), never the next word. */
  readonly attachedShorts: string;
  /** Long options that take the next word as their value unless given with `=`. */
  readonly valuedLongs: ReadonlySet<string>;
}

function spec(shortSkips: boolean, valuedShorts: string, attachedShorts: string, valuedLongs: readonly string[]): OptionSpec {
  return { shortSkips, valuedShorts, attachedShorts, valuedLongs: new Set(valuedLongs.map((name) => `--${name}`)) };
}

/** The git commands that run hooks and take `--no-verify`, with how each reads its options. */
const HOOKED: ReadonlyMap<string, OptionSpec> = new Map([
  [
    'commit',
    spec(true, 'mFCct', 'uS', [
      'message',
      'file',
      'reuse-message',
      'reedit-message',
      'fixup',
      'squash',
      'author',
      'date',
      'template',
      'cleanup',
      'trailer',
      'pathspec-from-file',
    ]),
  ],
  ['push', spec(false, 'o', '', ['repo', 'receive-pack', 'exec', 'push-option'])],
  ['merge', spec(false, 'mFsX', 'S', ['message', 'file', 'strategy', 'strategy-option', 'into-name', 'cleanup'])],
  [
    'pull',
    spec(false, 'sXj', '', ['strategy', 'strategy-option', 'depth', 'deepen', 'shallow-since', 'shallow-exclude', 'upload-pack', 'jobs', 'negotiation-tip', 'server-option']),
  ],
  ['rebase', spec(false, 'sXxC', 'S', ['onto', 'strategy', 'strategy-option', 'exec', 'whitespace'])],
  ['am', spec(true, 'Cp', 'S', ['whitespace', 'directory', 'exclude', 'include', 'patch-format', 'resolvemsg', 'empty'])],
  ['send-email', spec(false, '', '', [])],
]);

const NO_VERIFY = '--no-verify';
/** The shortest `--no-verify` git takes: `--no-` alone names no option. */
const MIN_NO_VERIFY = '--no-v'.length;

/** True for `--no-verify` or an abbreviation git expands to it. */
function isNoVerify(name: string): boolean {
  return name.length >= MIN_NO_VERIFY && NO_VERIFY.startsWith(name);
}

/** True when the shell may hand `word` on as several words or none: see `ShellWord.oneWord`. */
function maySplit(word: ShellWord): boolean {
  return word.dynamic && word.oneWord !== true;
}

/**
 * True when git may read `word`, only known when it runs and standing where an option may, as one or more options:
 * unless it stays one word that starts with written text other than a dash, such as `"origin/$BRANCH"`.
 */
function mayBeOption(word: ShellWord): boolean {
  const first = word.parts?.[0];
  return maySplit(word) || first?.kind !== 'text' || first.text.startsWith('-');
}

/**
 * What in `args` turns the hooks off, read as `options` says: the last of `--no-verify` (or `-n`) and `--verify`
 * wins, a value is never an option, and `--` or `--end-of-options` ends the options.
 *
 * A word only known when it runs may turn them off too: where an option may stand, it may hold `--no-verify` itself;
 * as a value, the shell drops an empty one and splits an unquoted one (Windows PowerShell 5.1 also splits one holding
 * a double quote), so git may read another word as an option. A glob may change which word git reads as an option
 * too: the shell puts the file names it matches in its place (`-?` may be `-m`). With either among them a `--verify`
 * cancels nothing: the last skip written counts, and with none written a word only known when it runs is a doubt.
 */
function skipOption(args: readonly ShellWord[], options: OptionSpec): Skip | undefined {
  let skip: string | undefined;
  let written: string | undefined;
  /** The first word only known when it runs that may change which words git reads as options. */
  let unread: ShellWord | undefined;
  /** True once a glob stands among the option words or their values. */
  let globbed = false;
  /** Takes the word after `index` as a value, noting one the shell may split, drop or expand to file names. */
  const valueAfter = (index: number): number => {
    const value = args[index + 1];
    if (value !== undefined) {
      unread ??= maySplit(value) ? value : undefined;
      globbed ||= globs(value);
    }
    return index + 1;
  };
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index];
    if (word === undefined || word.text === '--' || word.text === '--end-of-options') {
      break;
    }
    const { text } = word;
    globbed ||= globs(word);
    if (word.dynamic) {
      unread ??= mayBeOption(word) ? word : undefined;
      continue;
    }
    if (!text.startsWith('-') || text === '-') {
      continue;
    }
    if (text.startsWith('--')) {
      const equals = text.indexOf('=');
      const name = equals === -1 ? text : text.slice(0, equals);
      if (isNoVerify(name)) {
        skip = text;
        written = text;
      } else if (name === '--verify') {
        skip = undefined;
      } else if (equals === -1 && options.valuedLongs.has(name)) {
        index = valueAfter(index);
      }
      continue;
    }
    for (let at = 1; at < text.length; at += 1) {
      const short = text.charAt(at);
      if (short === 'n' && options.shortSkips) {
        skip = '-n';
        written = '-n';
      } else if (options.valuedShorts.includes(short)) {
        index = at === text.length - 1 ? valueAfter(index) : index;
        break;
      } else if (options.attachedShorts.includes(short)) {
        break;
      }
    }
  }
  if (unread === undefined) {
    const settled = globbed ? written : skip;
    return settled === undefined ? undefined : { by: settled, doubt: false };
  }
  return written === undefined ? { by: unread.text, doubt: true } : { by: written, doubt: false };
}

/**
 * What a `git config` invocation does to `core.hooksPath`, as written; a doubt when the key it writes is only known
 * when it runs; undefined when it leaves the key alone.
 */
function hooksPathWrite(invocation: GitInvocation): Skip | undefined {
  const write = configWrite(invocation.args);
  if (write === undefined) {
    return undefined;
  }
  const { key } = write;
  const by = write.kind === 'set' ? `git config ${key.text} ${write.value.text}` : `git config --unset ${key.text}`;
  if (key.dynamic) {
    return { by, doubt: true };
  }
  return key.text.toLowerCase() === HOOKS_PATH_KEY ? { by, doubt: false } : undefined;
}

/**
 * What turns one invocation's hooks off: an option, an override it inherits, or a `git config` of the hooks folder.
 * A skip written out wins over a doubt.
 */
function skipOf(invocation: GitInvocation): Skip | undefined {
  if (invocation.subcommand === 'config') {
    return hooksPathWrite(invocation);
  }
  const options = HOOKED.get(invocation.subcommand);
  if (options === undefined) {
    return undefined;
  }
  const option = skipOption(invocation.args, options);
  const { hooksOverride } = invocation;
  return option?.doubt !== false && hooksOverride !== undefined ? { by: hooksOverride, doubt: false } : option;
}

/**
 * The git commands among `invocations` that run, or may run, without the repository's hooks: a hooked command
 * (commit, push, merge, pull, rebase, am, send-email) given `--no-verify` (`-n` for commit and am) or run under a
 * hooks override (see `GitInvocation.hooksOverride`), and a `git config` that sets or unsets `core.hooksPath`, which
 * moves every later command off the hooks. A word only known when it runs that may do the same is a doubt (see
 * `HookSkip.doubt`).
 */
export function hookSkips(invocations: readonly GitInvocation[]): HookSkip[] {
  return invocations.flatMap((invocation) => {
    const skip = skipOf(invocation);
    return skip === undefined ? [] : [{ dir: invocation.dir, subcommand: invocation.subcommand, ...skip }];
  });
}
