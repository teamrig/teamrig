import * as nodePath from 'node:path';
import type { Assignment } from './launchers.ts';
import { searchPathAfter, searchPathFor, searchPathWith, skipsSearchPath, unblocked, UNSURE_RUN, type CommandRun, type SearchPath } from './search-path.ts';
import type { ShellDialect, ShellWord } from './tokenizer.ts';

/** The folder state of one shell: the top-level shell, or one bash subshell. Undefined marks a folder only known when the line runs. */
interface Frame {
  /** The bash subshell this frame belongs to; undefined for the top-level shell. */
  readonly id: number | undefined;
  dir: string | undefined;
  /** The folder `cd -` returns to. */
  previous: string | undefined;
  /** The `pushd` stack, newest last. */
  stack: (string | undefined)[];
  /** Whether this shell has a search path for `cd`. */
  search: SearchPath;
  /** True once a block or a function's body opened in this shell: a command after it may never run, so it clears no search path. */
  inBlock: boolean;
}

const CHANGE_DIR: Readonly<Record<ShellDialect, ReadonlySet<string>>> = {
  bash: new Set(['cd']),
  powershell: new Set(['cd', 'chdir', 'sl', 'set-location']),
  cmd: new Set(['cd', 'chdir']),
};
const PUSH_DIR: Readonly<Record<ShellDialect, ReadonlySet<string>>> = {
  bash: new Set(['pushd']),
  powershell: new Set(['pushd', 'push-location']),
  cmd: new Set(['pushd']),
};
const POP_DIR: Readonly<Record<ShellDialect, ReadonlySet<string>>> = {
  bash: new Set(['popd']),
  powershell: new Set(['popd', 'pop-location']),
  cmd: new Set(['popd']),
};
/** PowerShell location parameters whose value is the target folder; `-StackName` never reaches them (see Location.apply). */
const PS_PATH_PARAMETERS: ReadonlySet<string> = new Set(['-path', '-literalpath', '-lp', '-pspath']);

/** A bash `NAME=value` or `NAME+=value` word. */
const BASH_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;

/** A simple command as the folder reader takes it, without what bash allows before a builtin's name. */
interface BareCommand {
  readonly words: readonly ShellWord[];
  /** The assignments before the command, which hold for that command only. */
  readonly assignments: readonly ShellWord[];
  /** True behind `command`: bash runs its builtin there, while zsh runs a program, which moves no shell. */
  readonly unsure: boolean;
}

/** `words` past the assignments, `builtin` and `command` that leave a bash folder command a folder command. */
function bareCommand(words: readonly ShellWord[]): BareCommand {
  let at = 0;
  while (assignedName(words[at]) !== undefined) {
    at += 1;
  }
  const assignments = words.slice(0, at);
  let unsure = false;
  for (let prefix = words[at]; prefix?.dynamic === false && (prefix.text === 'builtin' || prefix.text === 'command'); prefix = words[at]) {
    unsure ||= prefix.text === 'command';
    at += 1;
    // `-p` only picks where `command` looks; `-v` and `-V` run nothing, so they stay and name no folder command.
    while (words[at]?.text === '--' || (prefix.text === 'command' && words[at]?.text === '-p')) {
      at += 1;
    }
  }
  return { words: words.slice(at), assignments, unsure };
}

/** The variable a bash assignment word sets; undefined for any other word. */
function assignedName(word: ShellWord | undefined): string | undefined {
  return BASH_ASSIGNMENT.exec(word?.text ?? '')?.[1];
}

/** Whether a shell that was in `before` and is now in `after` no longer knows its folder, or one its stack returns to. */
function losesFolder(before: Frame, after: Frame): boolean {
  const unknown = (stack: Frame['stack']): number => stack.filter((dir) => dir === undefined).length;
  return (before.dir !== undefined && after.dir === undefined) || unknown(after.stack) > unknown(before.stack);
}

/** Whether a bash `pushd` or `popd` takes `-n`, which changes only the stack and leaves the folder where it is. */
function onlyStack(args: readonly ShellWord[]): boolean {
  const end = args.findIndex((word) => word.text === '--');
  return (end < 0 ? args : args.slice(0, end)).some((word) => !word.dynamic && word.text === '-n');
}

/**
 * Where a `cd` target leads from `current`; `~` is the home folder. A path with a drive letter resolves by
 * Windows rules on every host (see {@link pathRules}), any other by `host`'s, the host's own unless a test
 * names another. Undefined when `current` is unknown and the target is relative.
 *
 * A target is resolved from `current` even when absolute: a Windows path rooted without a drive (`\x`, `/c/x` in
 * PowerShell) is on the current folder's drive, which resolving it alone would take from the guard process's own
 * folder instead (another drive, or none on a POSIX host).
 */
export function resolveDir(current: string | undefined, target: string, home: string, host: nodePath.PlatformPath = nodePath): string | undefined {
  const expanded = target === '~' || /^~[\\/]/.test(target) ? pathRules(host, home).join(home, target.slice(1)) : target;
  const rules = pathRules(host, current, expanded);
  if (current !== undefined) {
    return rules.resolve(current, expanded);
  }
  return rules.isAbsolute(expanded) ? rules.resolve(expanded) : undefined;
}

/** A Bash path as Windows names it on a Windows host (whose home names a drive): Git Bash's `/c/x` is `C:/x`; any other path as it is. */
export function bashDrivePath(path: string, home: string): string {
  const drive = /^[A-Za-z]:/.test(home) ? /^\/([A-Za-z])(\/|$)/.exec(path) : null;
  return drive === null ? path : `${(drive[1] ?? '').toUpperCase()}:/${path.slice(drive[0].length)}`;
}

/**
 * An argument as Git Bash hands it to a Windows program such as git: MSYS turns a word naming `/c/x`, or an option's
 * `=/c/x` value, into `C:/x`, so `git -C /c/x push` runs in `C:\x` (T2764). A word only known when it runs stays as it is.
 */
export function bashNativeWord(word: ShellWord, home: string): ShellWord {
  if (word.dynamic) {
    return word;
  }
  const option = /^(--?[\w-]+=)(.*)$/s.exec(word.text);
  const text = option === null ? bashDrivePath(word.text, home) : `${option[1] ?? ''}${bashDrivePath(option[2] ?? '', home)}`;
  return text === word.text ? word : { text, dynamic: false };
}

/**
 * The rules that resolve `paths`: Windows rules when any of them names a drive or a `\\` share or device root, since
 * only Windows writes one (so `cd /d D:\x` leads to `D:\x` on every host, and a file in the `\\host\share\` that
 * `cd //host/share` reached from a drive stays in it rather than under the guard's own folder), and the host's
 * rules otherwise.
 */
function pathRules(host: nodePath.PlatformPath, ...paths: readonly (string | undefined)[]): nodePath.PlatformPath {
  return paths.some((path) => driveOf(path) !== undefined || path?.startsWith('\\\\') === true) ? nodePath.win32 : host;
}

/** `dir` resolved and normalised, so a folder the line never leaves compares equal to one it returns to. */
function absoluteDir(dir: string, host: nodePath.PlatformPath): string {
  return pathRules(host, dir).resolve(dir);
}

/**
 * A folder command's target as its shell reads it: PowerShell and cmd take `\` as a separator on every host
 * (PowerShell on Linux too), while in bash it is part of a name, and Git Bash's `/c/x` is `C:/x` on Windows
 * (read as `C:\c\x`, git finds no repository there and the push guard asks, T2764).
 */
function shellPath(text: string, dialect: ShellDialect, home: string): string {
  return dialect === 'bash' ? bashDrivePath(text, home) : text.replaceAll('\\', '/');
}

/** The drive letter a Windows path names, lower case, if any. */
function driveOf(path: string | undefined): string | undefined {
  return /^([A-Za-z]):/.exec(path ?? '')?.[1]?.toLowerCase();
}

/**
 * The folder a command line's commands run in, as `cd`, `pushd`, `popd`, `Set-Location`, `Push-Location`
 * and `Pop-Location` move it. Each bash subshell (`( )`, `$( )`) gets its own copy, so a `cd` inside one never
 * moves the commands after it; a nested shell (`bash -c`) starts from a {@link child}. Every folder it gives,
 * the start folder and home included, is resolved and normalised.
 *
 * A location started with a `search` other than `ignored` also follows bash's search path (`CDPATH`): while one is
 * set, a relative `cd` may land in any folder it names, so the folder is unknown. Clearing it counts only where the
 * command surely runs, which {@link enter} is told.
 * Such a location alone takes the folder as unknown behind a prefix that may change it (`command cd sub`).
 */
export class Location {
  private frames: Frame[];
  /** The folder `~` names. */
  readonly home: string;
  /** The path rules of the host the line runs on, for every path that names no drive. */
  private readonly host: nodePath.PlatformPath;
  /** How the command last entered runs. */
  private run: CommandRun = UNSURE_RUN;

  constructor(dir: string | undefined, home: string, host: nodePath.PlatformPath = nodePath, search: SearchPath = 'ignored') {
    this.host = host;
    this.frames = [{ id: undefined, dir: dir === undefined ? undefined : absoluteDir(dir, host), previous: undefined, stack: [], search, inBlock: false }];
    this.home = absoluteDir(home, host);
  }

  /** The folder the next command runs in; undefined when it is only known when the line runs. */
  get dir(): string | undefined {
    return this.top.dir;
  }

  /** The search path a program started here inherits. */
  get search(): SearchPath {
    return this.top.search;
  }

  private get top(): Frame {
    const top = this.frames[this.frames.length - 1];
    if (top === undefined) {
      throw new Error('a location always keeps its top-level frame');
    }
    return top;
  }

  /**
   * Steps into the subshells a command runs in, outermost first, leaving any subshell it is no longer in. `run`
   * tells how the command runs there.
   */
  enter(subshells: readonly number[], run: CommandRun = UNSURE_RUN): void {
    let shared = 0;
    while (shared < subshells.length && this.frames[shared + 1]?.id === subshells[shared]) {
      shared += 1;
    }
    this.frames = this.frames.slice(0, shared + 1);
    for (const id of subshells.slice(shared)) {
      this.frames.push({ ...this.top, id, stack: [...this.top.stack] });
    }
    this.run = run;
    this.top.inBlock ||= run.opensBody;
  }

  /**
   * A location for a program or nested shell started here, such as `bash -c`, with the variables `env` its launcher
   * sets: it starts in this folder and moves on its own.
   */
  child(env: readonly Assignment[] = []): Location {
    return new Location(this.dir, this.home, this.host, searchPathWith(this.search, env));
  }

  /** Takes on where a script run in this same shell (`eval`, `Invoke-Expression`) left its location. */
  adopt(child: Location): void {
    const [root] = child.frames;
    if (root !== undefined) {
      // A search path the script cleared stays set here, as a variable before `eval` holds for the eval alone.
      Object.assign(this.top, { dir: root.dir, previous: root.previous, stack: [...root.stack], search: root.search === 'set' ? 'set' : this.top.search });
    }
  }

  /** Moves to a folder a launcher in a `dialect` line names, such as `env -C dir` or `-WorkingDirectory dir`. */
  moveTo(target: ShellWord, dialect: ShellDialect): void {
    this.change(target.dynamic ? undefined : resolveDir(this.dir, shellPath(target.text, dialect, this.home), this.home, this.host));
  }

  /**
   * Applies a command if it changes the folder; false for any other command, and for one behind a prefix
   * that only a location following the search path reads (see {@link Location}).
   */
  apply(command: readonly ShellWord[], dialect: ShellDialect): boolean {
    const bare: BareCommand = dialect === 'bash' ? bareCommand(command) : { words: command, assignments: [], unsure: false };
    const search = dialect === 'bash' ? this.followSearchPath(command) : 'ignored';
    if (this.top.search !== 'ignored' || bare.words.length === command.length) {
      return this.move(bare, dialect, search);
    }
    const before: Frame = { ...this.top, stack: [...this.top.stack] };
    const moved = this.move(bare, dialect, search);
    if (!losesFolder(before, this.top)) {
      return moved;
    }
    this.frames[this.frames.length - 1] = before;
    return false;
  }

  /** Moves as a command does that changes the folder; false for any other command. */
  private move({ words, assignments, unsure }: BareCommand, dialect: ShellDialect, search: SearchPath): boolean {
    const head = words[0];
    if (head === undefined || head.dynamic) {
      return false;
    }
    const name = head.text.toLowerCase();
    const args = words.slice(1);
    if (dialect === 'bash' && name === 'dirs') {
      // `dirs -c` empties the stack, so a later popd stays where it is; dirs starts its own program run all the same.
      if (args.some((word) => /^-[a-z]*c/.test(word.text))) {
        this.top.stack = [];
      }
      return false;
    }
    const folderCommand = CHANGE_DIR[dialect].has(name) || PUSH_DIR[dialect].has(name) || POP_DIR[dialect].has(name);
    if (folderCommand && dialect === 'powershell' && args.some((word) => word.text.length >= 2 && '-stackname'.startsWith(word.text.toLowerCase()))) {
      // A named stack (`-StackName`, or any prefix PowerShell takes for it) is one the guard does not follow, and
      // Set-Location -StackName makes it the stack later Push-Location and Pop-Location use.
      this.lose();
      return true;
    }
    if (folderCommand && unsure) {
      this.lose();
      return true;
    }
    if (CHANGE_DIR[dialect].has(name)) {
      this.changeDir(args, dialect, assignments, search);
    } else if (PUSH_DIR[dialect].has(name)) {
      this.pushDir(args, dialect, search);
    } else if (POP_DIR[dialect].has(name)) {
      this.popDir(args, dialect);
    } else {
      return false;
    }
    return true;
  }

  /**
   * Takes what a bash command does to its shell's search path, and gives the one the command itself runs with. A
   * folder command behind a keyword (`then cd sub`) is not followed; with a search path set, the folder is lost there.
   */
  private followSearchPath(command: readonly ShellWord[]): SearchPath {
    const top = this.top;
    if (top.search === 'ignored') {
      return 'ignored';
    }
    const { words: unkeyed, inBlock } = unblocked(command);
    top.inBlock ||= inBlock;
    const { words, assignments, unsure } = bareCommand(unkeyed);
    const after = searchPathAfter(assignments, words);
    if (after === 'set' || (after === 'clear' && this.run.sure && !top.inBlock && !unsure)) {
      top.search = after;
    }
    const own = searchPathFor(assignments) ?? top.search;
    if (inBlock && own === 'set' && this.searches(words)) {
      this.lose();
    }
    return own;
  }

  /** Whether a bash command is a `cd` or `pushd` whose target the search path, once set, may find elsewhere. */
  private searches(words: readonly ShellWord[]): boolean {
    const [head, ...args] = words;
    if (head === undefined || head.dynamic || !(CHANGE_DIR.bash.has(head.text) || PUSH_DIR.bash.has(head.text))) {
      return false;
    }
    const target = this.target(args, 'bash');
    return target !== null && target.text !== '-' && (target.dynamic || !skipsSearchPath(target.text));
  }

  private change(dir: string | undefined): void {
    const top = this.top;
    top.previous = top.dir;
    top.dir = dir;
  }

  /**
   * Stops trusting the folder and every folder it could return to: after a stack change the guard does not follow, a
   * `popd` or `cd -` that read a stale entry would name a known folder the line is not in.
   */
  private lose(): void {
    const top = this.top;
    top.dir = undefined;
    top.previous = undefined;
    top.stack = top.stack.map(() => undefined);
  }

  /** The target folder of a `cd`-like command; `null` when there is none, so the command keeps or resets the folder. */
  private target(args: readonly ShellWord[], dialect: ShellDialect): ShellWord | null {
    const operands: ShellWord[] = [];
    let options = true;
    for (let index = 0; index < args.length; index += 1) {
      const word = args[index];
      if (word === undefined) {
        break;
      }
      const lower = word.text.toLowerCase();
      if (options && dialect === 'powershell' && PS_PATH_PARAMETERS.has(lower)) {
        return args[index + 1] ?? null;
      }
      if (options && word.text === '--') {
        options = false;
      } else if (options && !word.dynamic && (dialect === 'cmd' ? /^\/[A-Za-z]$/ : /^-[A-Za-z@]/).test(word.text)) {
        continue;
      } else {
        operands.push(word);
      }
    }
    if (operands.length === 0) {
      return null;
    }
    // cmd's cd joins its operands, so `cd Program Files` needs no quotes.
    return dialect === 'cmd' ? { text: operands.map((word) => word.text).join(' '), dynamic: operands.some((word) => word.dynamic) } : (operands[0] ?? null);
  }

  private resolveTarget(target: ShellWord, dialect: ShellDialect, search: SearchPath): string | undefined {
    if (target.dynamic) {
      return undefined;
    }
    if (target.text === '-') {
      return this.top.previous;
    }
    if (search === 'set' && !skipsSearchPath(target.text)) {
      return undefined;
    }
    return resolveDir(this.dir, shellPath(target.text, dialect, this.home), this.home, this.host);
  }

  private changeDir(args: readonly ShellWord[], dialect: ShellDialect, assignments: readonly ShellWord[], search: SearchPath): void {
    const target = this.target(args, dialect);
    const bound = new Set(assignments.map(assignedName));
    if ((target === null && bound.has('HOME')) || (target?.text === '-' && bound.has('OLDPWD'))) {
      // The command's own HOME or OLDPWD names the folder, not the ones the guard knows.
      this.change(undefined);
      return;
    }
    if (target === null) {
      // A bare `cd` goes home in bash; PowerShell's and cmd's keep (or only print) the folder.
      if (dialect === 'bash') {
        this.change(this.home);
      }
      return;
    }
    if (target.text === '+' && dialect === 'powershell') {
      this.change(undefined);
      return;
    }
    const explicitDrive = args.some((word) => word.text.toLowerCase() === '/d');
    const drive = driveOf(target.text);
    if (dialect === 'cmd' && !target.dynamic && drive !== undefined && drive !== driveOf(this.dir) && !explicitDrive) {
      // Without /d, cmd's cd only sets that drive's folder and stays where it is.
      return;
    }
    this.change(this.resolveTarget(target, dialect, search));
  }

  private pushDir(args: readonly ShellWord[], dialect: ShellDialect, search: SearchPath): void {
    const top = this.top;
    const target = this.target(args, dialect);
    if (target === null) {
      // A bare pushd swaps the top two folders in bash, saves the folder in PowerShell, and only prints in cmd.
      if (dialect === 'bash' && onlyStack(args)) {
        this.lose();
      } else if (dialect === 'powershell') {
        top.stack.push(top.dir);
      } else if (dialect === 'bash' && top.stack.length > 0) {
        const other = top.stack.pop();
        top.stack.push(top.dir);
        this.change(other);
      }
      return;
    }
    if (dialect === 'bash' && /^[+-]\d+$/.test(target.text)) {
      // pushd +N and -N rotate the stack, which the guard does not track.
      this.lose();
      return;
    }
    const dir = this.resolveTarget(target, dialect, search);
    if (dialect === 'bash' && onlyStack(args)) {
      // `pushd -n dir` adds dir under the current folder and stays where it is.
      top.stack.push(dir);
      return;
    }
    top.stack.push(top.dir);
    this.change(dir);
  }

  private popDir(args: readonly ShellWord[], dialect: ShellDialect): void {
    const top = this.top;
    if (this.target(args, dialect) !== null) {
      // `popd +N` / `-N` drops an entry and may move; the guard stops trusting the folder.
      this.lose();
      return;
    }
    if (dialect === 'bash' && onlyStack(args)) {
      // `popd -n` drops the entry under the current folder and stays where it is.
      top.stack.pop();
      return;
    }
    if (top.stack.length > 0) {
      this.change(top.stack.pop());
    }
  }
}
