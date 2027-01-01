import { runGit } from '../core/git-run.ts';
import { SHIP_TOKEN, TOKEN_PREFIX } from '../issues/token-names.ts';
import type { LineRuns, ProgramRun } from '../package-guard/programs.ts';
import { changesVariable } from '../package-guard/variable-change.ts';
import { isKnownWord, type ShellWord } from '../push-guard/tokenizer.ts';
import { settingCommands } from './command-settings.ts';
import { asksCredentialHelper } from './credential-helper-call.ts';
import type { SecretFinding } from './findings.ts';

/** A way a shell line reads a saved credential, and how the refusal names it. */
interface CredentialRead {
  readonly label: string;
  readonly pattern: RegExp;
  /** A name the store holds a key under, not an API that reads it: a search of tracked source for it reads no store. */
  readonly name?: true;
  /** An API only code calls into: a line whose programs only list or search files runs no code, so it reads no store. */
  readonly api?: true;
}

/**
 * The commands that read a credential out of the host's store, matched over a run's line (`<program> <args>`, the
 * program as the guards compare it, in lowercase). Each lookahead starts at the line's start, so a match costs time in
 * proportion to the line. A quiet run counts too: a session that only captures a key (`T=$(gh auth token)`) holds it
 * all the same. `cmdkey /list` and the macOS lookups without `-w` print only the entries' names, but they name what to
 * read next, and a case-ignored pattern cannot tell `-g` (print the password) from `-G` (a filter).
 */
const STORE_COMMANDS: readonly CredentialRead[] = [
  { label: 'git credential fill', pattern: /^git(?=\s)(?=[\s\S]*\scredential\s+fill(?:\s|$))/i },
  { label: 'git credential-<helper> get', pattern: /^git(?=\s)(?=[\s\S]*\scredential-[\w-]+\s+get(?:\s|$))/i },
  { label: 'git-credential-<helper> get', pattern: /^git-credential-[\w-]+(?=\s)(?=[\s\S]*\sget(?:\s|$))/i },
  { label: 'gh auth token', pattern: /^gh(?=\s)(?=[\s\S]*\sauth\s+token(?:\s|$))/i },
  { label: 'gh auth status --show-token', pattern: /^gh(?=\s)(?=[\s\S]*\sauth\s+status(?:\s|$))(?=[\s\S]*\s(?:-t|--show-token(?:=true)?)(?:\s|$))/i },
  { label: 'security find-*-password', pattern: /^security(?=\s)(?=[\s\S]*\s(?:find-(?:generic|internet)-password|dump-keychain)(?:\s|$))/i },
  { label: 'secret-tool lookup', pattern: /^secret-tool(?=\s)(?=[\s\S]*\s(?:lookup|search)(?:\s|$))/i },
  { label: 'cmdkey /list', pattern: /^cmdkey(?=\s)(?=[\s\S]*\s[/-]list(?::\S*)?(?:\s|$))/i },
  { label: 'vaultcmd /listcreds', pattern: /^vaultcmd(?=\s)(?=[\s\S]*\s[/-]listcreds(?::\S*)?(?:\s|$))/i },
  { label: 'keyring get', pattern: /^keyring(?=\s)(?=[\s\S]*\sget(?:\s|$))/i },
  { label: 'Get-Secret', pattern: /^get-secret(?:\s|$)/i },
];

/** How a refusal names teamrig's own git credential helper asked for a key. */
const HELPER_READ = 'teamrig git-credential get';

/** A regular expression source that matches `text` as written. */
function literally(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * What a line reads a saved credential with wherever it stands, matched over the whole line: an API that inline code,
 * a PowerShell type or a script calls (`CredReadW`, `PasswordVault`, `keyring.get_password`, `keytar`), and the names
 * teamrig saves its GitHub tokens under, so no session reads or replaces another's key by name. Reading the whole line
 * finds them in a `node -e` script or a PowerShell `Add-Type` block the program reading never opens. teamrig's own git
 * credential helper prints a saved key when asked `get` (T4897), so the word `git-credential` followed by `get` is a
 * read under any launcher (`teamrig`, `teamrig.cmd`, `node <path>/main.js`) and with any stdin; a line that only names
 * the helper, as `git config ... credential.helper` does, asks nothing (T5104). The two words may also stand as
 * members of a quoted list, as code that starts a program passes them; credential-helper-call.ts reads the rest.
 */
const STORE_TEXTS: readonly CredentialRead[] = [
  { label: HELPER_READ, pattern: /(?<![\w-])git-credential(?:["']?\s+["']?|\\?["']\s*,\s*\\?["'])get(?![\w-])/i },
  { label: 'CredRead', pattern: /\bCred(?:Read|Enumerate)[AW]?\b/i, api: true },
  { label: 'PasswordVault', pattern: /\bPasswordVault\b/i, api: true },
  { label: 'Get-StoredCredential', pattern: /\bGet-StoredCredential\b/i, api: true },
  { label: 'keyring.get_password', pattern: /\bkeyring\.get_(?:password|credential)\b/i, api: true },
  { label: 'keytar', pattern: /\bkeytar\b/i, api: true },
  { label: `${TOKEN_PREFIX}<owner>`, pattern: new RegExp(`\\b${literally(TOKEN_PREFIX)}`, 'i'), name: true },
  { label: SHIP_TOKEN, pattern: new RegExp(`\\b${literally(SHIP_TOKEN)}\\b`, 'i'), name: true },
];

/** An allow-list of options, spelled exactly: git takes any unique prefix of a long option, so a deny-list misses. */
interface Options {
  /** Options that take no value. */
  readonly plain: ReadonlySet<string>;
  /** Options that take the next word as their value, or a value joined to them (`-A3`, `--max-depth=2`). */
  readonly valued: ReadonlySet<string>;
}

/**
 * The git options allowed before `grep`: the pager stays off. `-C <dir>` is left out: with `grep.fallbackToNoIndex`
 * set, git searches a folder that is no repository as `--no-index` would, and the session's own checkout needs no `-C`.
 */
const GIT_OPTIONS: Options = { plain: new Set(['--no-pager', '-P']), valued: new Set() };

/**
 * The `git grep` options allowed after the subcommand: read-only matching and output options. Left out on purpose:
 * `--no-index` and `--untracked` (with a moved work tree) search folders outside the repository, `-O`/
 * `--open-files-in-pager` starts a program on the files found, and `--textconv` starts the configured converters.
 */
const GREP_OPTIONS: Options = {
  plain: new Set([
    ...['-n', '-i', '-w', '-v', '-l', '-L', '-c', '-h', '-H', '-I', '-o', '-q', '-z', '-E', '-F', '-G', '-P', '-W', '--'],
    ...['--line-number', '--ignore-case', '--word-regexp', '--invert-match', '--files-with-matches'],
    ...['--files-without-match', '--count', '--name-only', '--only-matching', '--quiet', '--null'],
    ...['--extended-regexp', '--fixed-strings', '--basic-regexp', '--perl-regexp', '--function-context'],
    ...['--heading', '--break', '--column', '--full-name', '--and', '--or', '--not', '--all-match', '--cached'],
  ]),
  valued: new Set(['-e', '-f', '-A', '-B', '-C', '-m', '--max-depth', '--max-count', '--threads', '--context']),
};

/**
 * Where the words from `at` stop being allowed options: the index of the first word that is not an option (or the
 * end), or -1 when an option is not on the list. A short-option bundle (`-niw`) passes when each of its letters is a
 * plain option; a valued option takes its value joined (`-A3`, `--threads=2`) or as the next word, whatever it holds.
 */
function optionsEnd(args: readonly string[], at: number, options: Options, untilEnd: boolean): number {
  for (; at < args.length; at += 1) {
    const arg = args[at] ?? '';
    if (!arg.startsWith('-') || arg === '-') {
      if (untilEnd) continue;
      return at;
    }
    if (options.plain.has(arg)) continue;
    if (options.valued.has(arg)) {
      at += 1;
      continue;
    }
    const joined = arg.startsWith('--') ? (arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg) : arg.slice(0, 2);
    if (joined !== arg && options.valued.has(joined)) continue;
    const bundle = /^-[A-Za-z]{2,}$/.test(arg) && [...arg.slice(1)].every((letter) => options.plain.has(`-${letter}`));
    if (!bundle) return -1;
  }
  return at;
}

/**
 * True when `run` is a `git grep` that searches only the repository and starts nothing else (#1469): the program
 * word is a bare `git` (a PATH lookup, not a file named git that would get the name as an argument), no wrapper
 * feeds it arguments from stdin, no word is expanded by the shell (`$X` or an unquoted `*` may become any option, so
 * the allow-list could not read it), and every option on either side of the subcommand is on its allow-list above.
 */
function repoSearch(run: ProgramRun): boolean {
  const plain = (word: ShellWord): boolean => isKnownWord(word, run.dialect);
  if (run.program.text !== 'git' || run.stdinArgs || !run.args.every(plain)) return false;
  const args = run.args.map((arg) => arg.text);
  const at = optionsEnd(args, 0, GIT_OPTIONS, false);
  return at >= 0 && args[at] === 'grep' && optionsEnd(args, at + 1, GREP_OPTIONS, true) >= 0;
}

/**
 * Where a line starts, for the repository-search exception: `git grep` outside a work tree searches the plain folder
 * when `grep.fallbackToNoIndex` is set, so the exception holds only for a search run where the line starts, and only
 * when git finds a work tree there.
 */
export interface SearchStart {
  /** The folder the line starts in, as the walker resolves it; undefined when unknown. */
  readonly dir: string | undefined;
  /** Whether `dir` lies inside a git work tree. */
  readonly inWorkTree: (dir: string) => boolean;
}

/**
 * Git's own answer, so an empty or broken `.git` that git skips is no work tree; any failure, and a git that gives no
 * answer, reads as none. It runs through the kit's git runner, which drops the variables that point git elsewhere.
 */
export function gitWorkTree(dir: string): boolean {
  const run = runGit(dir, ['rev-parse', '--is-inside-work-tree'], WORK_TREE_TIMEOUT_MS);
  return run.status === 0 && run.unanswered === undefined && run.stdout.trim() === 'true';
}

/** Well inside a guard's time limit; a git slower than this leaves the credential name refused. */
const WORK_TREE_TIMEOUT_MS = 3_000;

/** No folder known: the exception never holds, as for a line run on another host. */
export const NO_SEARCH_START: SearchStart = { dir: undefined, inWorkTree: () => false };

/**
 * True when the line runs only repository searches (`repoSearch`) and nothing else: no command that starts no
 * program (a shell variable set alone), none whose program the walker cannot name, no shell fed from a pipe, and no
 * environment set for what it starts (`NAME=value git`, `env NAME=value git`), since the environment can name a
 * program git starts. Each search runs where the line starts, on a line that moves no folder or folder stack at all
 * (no `cd`, `pushd`, `popd` or `Set-Location`, even one that seems to come back), so no misread of a move can place
 * a search elsewhere, and that folder lies inside a git work tree, asked last as it starts git. The shell reader holds a
 * `git grep` pathspec's git pick to the same terms (shell.ts), as any other step could change what git then reads.
 */
export function onlyRepoSearches(runs: LineRuns, start: SearchStart): boolean {
  const dir = start.dir;
  return (
    dir !== undefined &&
    runs.programs.length > 0 &&
    runs.programs.every((run) => repoSearch(run) && run.dir === dir) &&
    runs.moves.length === 0 &&
    runs.bare.length === 0 &&
    runs.opaque.length === 0 &&
    runs.fedShells.length === 0 &&
    runs.foreignShells.length === 0 &&
    runs.envEdits.length === 0 &&
    start.inWorkTree(dir)
  );
}

/**
 * Programs that only list files or search their text and start nothing they are given, whatever their options: none
 * loads a library, so a store API it names (a dependency folder `ls`, a `grep` for the API in source) is only text to
 * it (#2200). `find` passes with no action predicate (`FIND_ACTIONS`), and `git grep` by `repoSearch`'s allow-lists.
 */
const LISTERS: ReadonlySet<string> = new Set([
  ...['ls', 'dir', 'stat', 'du', 'find', 'grep', 'egrep', 'fgrep', 'head', 'tail', 'wc'],
  ...['get-childitem', 'gci', 'get-item', 'gi', 'test-path'],
]);

/** The `find` predicates that start a program or write a file, which no plain listing holds. */
const FIND_ACTIONS: ReadonlySet<string> = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fls', '-fprint', '-fprint0', '-fprintf']);

/**
 * True when `run` only lists or searches files: a `git grep` of the repository, or a bare-named program of `LISTERS`
 * (a PATH lookup, not a file of that name), started by no package runner, with no argument fed from stdin or expanded
 * by the shell (`$X` may become `-exec`), and for `find` no action predicate.
 */
function listsOnly(run: ProgramRun): boolean {
  if (repoSearch(run)) return true;
  const plain = (word: ShellWord): boolean => isKnownWord(word, run.dialect);
  const program = run.program.text.toLowerCase();
  if (!LISTERS.has(program) || !plain(run.program) || run.packageRunner !== undefined || run.stdinArgs || !run.args.every(plain)) return false;
  return program !== 'find' || !run.args.some((arg) => FIND_ACTIONS.has(arg.text));
}

/**
 * True when the line only lists or searches files (`listsOnly`) and runs no code another way: no command that starts no
 * program (a PowerShell expression can call a store API itself), none whose program the walker cannot name, no shell
 * fed from a pipe or read from a file, and no environment set for what it starts (`LD_PRELOAD=x.so ls`).
 */
export function onlyListings(runs: LineRuns): boolean {
  return (
    runs.programs.length > 0 &&
    runs.programs.every(listsOnly) &&
    runs.bare.length === 0 &&
    runs.opaque.length === 0 &&
    runs.fedShells.length === 0 &&
    runs.foreignShells.length === 0 &&
    runs.envEdits.length === 0 &&
    runs.files.length === 0
  );
}

/**
 * Programs that only print the words they are given, or copy their stdin, and start nothing: a here-document written
 * to a file through one is text, whatever it names. `cat` passes only with no word after it, so it copies the line's
 * own stdin and opens no file that could hold a saved key; `sed` stays out, as its `e` command runs a shell.
 */
const TEXT_WRITERS: ReadonlySet<string> = new Set(['echo', 'printf', 'tee', 'write-output', 'set-content', 'add-content', 'out-file']);

/**
 * The teamrig commands that only write the register or the inbox: a credential name in their text (`--text`, `--note`,
 * `--proof`) is prose about it, and none of them opens the store (T6785, items 4 and 7 of security's 12-08 triage).
 */
const RECORD_COMMANDS: ReadonlySet<string> = new Set(['add', 'set', 'update', 'approve', 'inbox add']);

/**
 * True when `run` only writes text: a bare-named program of `TEXT_WRITERS`, a bare `cat` with no word, or a bare
 * `teamrig` running one of `RECORD_COMMANDS`, started by no package runner and with no argument fed from stdin or
 * expanded by the shell (`"$(gh auth token)"` runs a program, which the walker reads as its own run).
 */
function writesTextOnly(run: ProgramRun): boolean {
  const plain = (word: ShellWord): boolean => isKnownWord(word, run.dialect);
  if (!plain(run.program) || run.packageRunner !== undefined || run.stdinArgs || !run.args.every(plain)) return false;
  const program = run.program.text.toLowerCase();
  if (program === 'cat') return run.args.length === 0;
  return program === 'teamrig' ? writesRecord(run) : TEXT_WRITERS.has(program);
}

/** True when the words of a teamrig `run` start with one of `RECORD_COMMANDS`, known before the line runs. */
function writesRecord(run: ProgramRun): boolean {
  const [first, second] = run.args.slice(0, 2).map((arg) => (isKnownWord(arg, run.dialect) ? arg.text : undefined));
  return first !== undefined && (RECORD_COMMANDS.has(first) || (second !== undefined && RECORD_COMMANDS.has(`${first} ${second}`)));
}

/** Programs beside `LISTERS` that search text and start nothing of their words: `rg --pre` hands its program a path only. */
const SEARCHERS: ReadonlySet<string> = new Set(['rg', 'select-string', 'sls', 'findstr']);

/** The git subcommands that only search files or history. */
const GIT_SEARCHES: ReadonlySet<string> = new Set(['grep', 'log']);

/** The git options that may stand before such a search: `-C <dir>` only moves it, while `-c` could name a program. */
const GIT_SEARCH_OPTIONS: Options = { plain: GIT_OPTIONS.plain, valued: new Set(['-C']) };

/** An option of `git grep` that starts a program on the files found, bundled (`-nO`) or shortened as git takes it. */
const GREP_OPENS = /^(?:-[^-efmABC]*O|--op)/;

/**
 * Commands that may make a bare program name start another file or a function, so a later `grep` may start anything:
 * they rename it, or load a script or a module that may.
 */
const RENAMERS: ReadonlySet<string> = new Set([
  ...['alias', 'hash', 'enable', '.', 'source'],
  ...['set-alias', 'new-alias', 'sal', 'nal', 'import-module', 'ipmo'],
]);

/** A path on PowerShell's alias or function drive (`alias:sls`, `-Path:function:sls`), where writing an item names a program. */
const NAME_DRIVE = /(?:^|[:\\])(?:alias|function):(?!\s)/i;
/** The same item as a variable (`$alias:sls = 'x'`), which the walker drops from the runs once it reads the assignment. */
const NAME_DRIVE_VARIABLE = /\$\{?(?:alias|function):/i;

/** The variables that decide which file a bare program name starts; any other (`LC_ALL=C grep`) leaves it as it was. */
const LOOKUP_VARIABLES: readonly string[] = ['PATH', 'PATHEXT'];

/**
 * True when `run` starts nothing from its words, known or not, so the credential helper's name among them is only text:
 * a bare-named search or listing (not `find`, whose unknown word may be `-exec`), `git grep` or `git log`, or a teamrig
 * command that only writes a record.
 */
function namesOnly(run: ProgramRun): boolean {
  if (!isKnownWord(run.program, run.dialect) || run.packageRunner !== undefined) return false;
  const program = run.program.text.toLowerCase();
  if (program === 'teamrig') return writesRecord(run);
  if (program !== 'git') return SEARCHERS.has(program) || (LISTERS.has(program) && program !== 'find');
  const words = run.args.map((arg) => (isKnownWord(arg, run.dialect) ? arg.text : ''));
  const at = optionsEnd(words, 0, GIT_SEARCH_OPTIONS, false);
  return GIT_SEARCHES.has(words[at] ?? '') && !(words[at] === 'grep' && opensFiles(run.args.slice(at + 1)));
}

/**
 * True when a word among the `args` of a `git grep` may be the option that starts a program; `-O$P` does whatever `$P`
 * holds. A `--` ends the options only where it is no value of the option before it (`-e --`), so words after one count too.
 */
function opensFiles(args: readonly ShellWord[]): boolean {
  return args.some((arg) => GREP_OPENS.test(arg.text));
}

/**
 * True when the line may change what a bare program name starts in its own shell: a command of `RENAMERS`, a script
 * file PowerShell or cmd runs in that shell, or anything but a search or listing given an item of the alias or function
 * drive. A script with a shell of its own (`bash x.sh`) renames nothing here.
 */
function renamesPrograms(command: string, runs: LineRuns): boolean {
  return (
    runs.shellScripts.length > 0 ||
    NAME_DRIVE_VARIABLE.test(command) ||
    runs.moves.some((words) => words.some((word) => NAME_DRIVE.test(word.text))) ||
    runs.programs.some((run) => RENAMERS.has(run.name) || (run.dialect === 'powershell' && !namesOnly(run) && run.args.some((arg) => NAME_DRIVE.test(arg.text))))
  );
}

/**
 * True when the line's parsed words ask teamrig's git credential helper for a key. A run that only names the helper
 * (`namesOnly`) passes while nothing on the line can change what its program word starts: no program renamed
 * (`renamesPrograms`), no change of where programs are looked up, and no command or shell the walker cannot read, a
 * function's body among them.
 */
function helperCalled(command: string, runs: LineRuns): boolean {
  const certain =
    runs.opaque.length === 0 &&
    runs.fedShells.length === 0 &&
    runs.foreignShells.length === 0 &&
    !LOOKUP_VARIABLES.some((name) => changesVariable(runs, name)) &&
    !renamesPrograms(command, runs);
  return asksCredentialHelper(runs, (run) => certain && namesOnly(run));
}

/**
 * True when the line only writes text (`writesTextOnly`) and runs no code another way, held to the same terms as
 * `onlyListings`: a heredoc saved to a file and run on the same line (`cat > x.js <<EOF ... EOF; node x.js`) starts a
 * program no writer is.
 */
function onlyTextWrites(runs: LineRuns): boolean {
  return (
    runs.programs.length > 0 &&
    runs.programs.every(writesTextOnly) &&
    runs.bare.length === 0 &&
    runs.opaque.length === 0 &&
    runs.fedShells.length === 0 &&
    runs.foreignShells.length === 0 &&
    runs.envEdits.length === 0 &&
    runs.files.length === 0
  );
}

/**
 * The store commands as a script's text writes them, wherever they stand: a script that runs one through a child
 * process or a shell holds it as one string (`execSync('gh auth token')`).
 */
const SCRIPT_COMMANDS: readonly CredentialRead[] = [
  { label: 'git credential fill', pattern: /\bgit\s+credential\s+fill\b/i },
  { label: 'git credential-<helper> get', pattern: /\bgit[\s-]credential-[\w-]+\s+get\b/i },
  { label: 'gh auth token', pattern: /\bgh\s+auth\s+token\b/i },
  { label: 'gh auth status --show-token', pattern: /\bgh\s+auth\s+status\b[^\n]*?\s(?:-t|--show-token)\b/i },
  { label: 'security find-*-password', pattern: /\b(?:find-(?:generic|internet)-password|dump-keychain)\b/i },
  { label: 'secret-tool lookup', pattern: /\bsecret-tool\s+(?:lookup|search)\b/i },
  { label: 'cmdkey /list', pattern: /\bcmdkey(?:\.exe)?\s+[/-]list\b/i },
  { label: 'vaultcmd /listcreds', pattern: /\bvaultcmd(?:\.exe)?\s+[/-]listcreds\b/i },
  { label: 'keyring get', pattern: /\bkeyring\s+get\b/i },
  { label: 'Get-Secret', pattern: /\bGet-Secret\b/i },
];

/**
 * The saved credentials a script's text reads (T3038): a store command written as one string, a store API, or a name
 * teamrig saves its GitHub tokens under. `script` is the script as the line names it, for the refusal.
 */
export function scriptCredentialFindings(text: string, script: string): SecretFinding[] {
  return [...SCRIPT_COMMANDS, ...STORE_TEXTS]
    .filter(({ pattern }) => pattern.test(text))
    .map(({ label }): SecretFinding => ({ kind: 'credential', via: `${label} in ${script}` }));
}

/**
 * The saved credentials a shell line reads: each run whose command reads the store, printed or not, then each store API
 * or teamrig credential name the line's text holds. Once the guard refuses these, a key saved for one tool draws a line
 * between sessions; until then any session could read every key its user saved. A credential name stands aside on a
 * line that runs only repository searches: it is text being looked for there, and a search of tracked files reads no
 * store. A store API stands aside on a line that only lists or searches files, which loads no code to call it. Both
 * stand aside on a line that only writes text (`onlyTextWrites`): a spec saved through a here-document, or a register
 * note that names the store's entry, reads no key. A setting whose value is a command (`settingCommands`) is read as the
 * line itself is, since the tool it is set for starts it; what stands aside is asked of the line's own runs alone.
 */
export function credentialReadFindings(command: string, runs: LineRuns, start: SearchStart): SecretFinding[] {
  const started = [{ text: command, runs }, ...settingCommands(runs)];
  const lines = started.flatMap((each) => each.runs.programs).map((run) => [run.name, ...run.args.map((arg) => arg.text)].join(' '));
  const byRun = STORE_COMMANDS.filter(({ pattern }) => lines.some((line) => pattern.test(line)));
  const helperAsked = (): boolean => started.some((each) => helperCalled(each.text, each.runs));
  const named = STORE_TEXTS.filter(({ label, pattern }) => pattern.test(command) || (label === HELPER_READ && helperAsked()));
  const onlyText = named.some(({ name, api }) => name === true || api === true) && onlyTextWrites(runs);
  // Asked only when a credential name is on the line, as the work-tree check starts git.
  const onlySearches = !onlyText && named.some(({ name }) => name === true) && onlyRepoSearches(runs, start);
  const onlyLists = named.some(({ api }) => api === true) && onlyListings(runs);
  const byText = named.filter(({ name, api }) => !((name === true && (onlyText || onlySearches)) || (api === true && (onlyText || onlyLists))));
  return [...byRun, ...byText].map(({ label }): SecretFinding => ({ kind: 'credential', via: label }));
}
