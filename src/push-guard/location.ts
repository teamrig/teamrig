import * as nodePath from 'node:path';
import { absoluteDir, bashDrivePath, driveOf, resolveDir, startsAtHome } from './folder-paths.ts';
import { assignedName, isAssignment, type Assignment } from './launchers.ts';
import { OpenBlocks } from './open-blocks.ts';
import {
  HOME_FOLDER,
  PREVIOUS_FOLDER,
  searchPathAfter,
  searchPathFor,
  searchPathWith,
  skipsSearchPath,
  unblocked,
  UNSURE_RUN,
  type CommandRun,
  type FolderVariables,
  type SearchPath,
} from './search-path.ts';
import type { ShellDialect, ShellWord } from './tokenizer.ts';
import { maySet } from './watched-variables.ts';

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
  /** See {@link FolderVariables.homeMoved}; only a shell that follows the search path turns it on. */
  homeMoved: boolean;
  /** True once a block or a function's body opened in this shell: a command after it may never run, so it clears no search path. */
  inBlock: boolean;
  /** The blocks open here, which tell whether a folder command surely moves this shell; only a shell that follows the search path reads them. */
  readonly blocks: OpenBlocks;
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

/** The value of a variable whose setting shows only its name. */
const UNREAD_VALUE: ShellWord = { text: '', dynamic: true };

/** A simple command as the folder reader takes it, without what bash allows before a builtin's name. */
interface BareCommand {
  readonly words: readonly ShellWord[];
  /** The assignments before the command, which hold for that command only. */
  readonly assignments: readonly ShellWord[];
  /**
   * True when a folder command here may leave the shell where it is: behind `command` (bash runs its builtin there,
   * zsh a program), and for a reader of blocks also where the command may not run, or runs in a shell of its own.
   */
  readonly unsure: boolean;
}

/** `words` past the assignments, `builtin` and `command` that leave a bash folder command a folder command. */
function bareCommand(words: readonly ShellWord[]): BareCommand {
  let at = 0;
  while (isAssignment(words[at]?.text ?? '')) {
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
 * A folder command's target as its shell reads it: PowerShell and cmd take `\` as a separator on every host
 * (PowerShell on Linux too), while in bash it is part of a name, and Git Bash's `/c/x` is `C:/x` on Windows
 * (read as `C:\c\x`, git finds no repository there and the push guard asks, T2764).
 */
function shellPath(text: string, dialect: ShellDialect, home: string): string {
  return dialect === 'bash' ? bashDrivePath(text, home) : text.replaceAll('\\', '/');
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
 * Such a location alone takes the folder as unknown behind a prefix that may change it (`command cd sub`), after a
 * bare `cd` or a `~` once the line may have set `HOME`, and after a `cd -` once it may have set `OLDPWD`. It alone
 * reads a folder command behind a keyword too: `{ cd sub` moves the shell, while one that may not run (`then cd sub`)
 * or runs in a shell of its own (`cd sub | x`) leaves the folder unknown.
 */
export class Location implements FolderVariables {
  private frames: Frame[];
  /** The folder `~` names. */
  readonly home: string;
  /** The path rules of the host the line runs on, for every path that names no drive. */
  private readonly host: nodePath.PlatformPath;
  /** How the command last entered runs. */
  private run: CommandRun = UNSURE_RUN;
  /** True when the command last applied may not run in this shell; see {@link OpenBlocks}. */
  private unsureRun = false;

  constructor(dir: string | undefined, home: string, host: nodePath.PlatformPath = nodePath, search: SearchPath = 'ignored', homeMoved = false) {
    this.host = host;
    const start = dir === undefined ? undefined : absoluteDir(dir, host);
    this.frames = [{ id: undefined, dir: start, previous: undefined, stack: [], search, homeMoved, inBlock: false, blocks: new OpenBlocks() }];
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

  /** Whether a program started here may inherit another `HOME` than the user's own. */
  get homeMoved(): boolean {
    return this.top.homeMoved;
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
      this.frames.push({ ...this.top, id, stack: [...this.top.stack], blocks: new OpenBlocks() });
    }
    this.run = run;
    this.top.inBlock ||= run.opensBody;
  }

  /**
   * A location for a program or nested shell started here, such as `bash -c`, with the variables `env` its launcher
   * sets: it starts in this folder and moves on its own.
   */
  child(env: readonly Assignment[] = []): Location {
    const { search, homeMoved } = this.inherited(env);
    return new Location(this.dir, this.home, this.host, search, homeMoved);
  }

  /**
   * Takes a variable that a PowerShell or cmd line sets for the shells and programs it starts later. Those shells
   * match its name in any case, and its value is not read, so one that empties it counts as setting it.
   */
  setInherited(name: string): void {
    Object.assign(this.top, this.inherited([{ name: name.toUpperCase(), value: UNREAD_VALUE }]));
  }

  /** What a program started here with the variables `env` set inherits for its folder commands. */
  private inherited(env: readonly Assignment[]): FolderVariables {
    return {
      search: searchPathWith(this.search, env),
      homeMoved: this.homeMoved || (this.search !== 'ignored' && env.some(({ name }) => HOME_FOLDER.names.has(name))),
    };
  }

  /** A word of a command here, only known when it runs where its `~` names a home folder the line may have moved. */
  homeWord(word: ShellWord): ShellWord {
    return this.homeMoved && !word.dynamic && startsAtHome(word.text) ? { text: word.text, dynamic: true } : word;
  }

  /** Takes on where a script run in this same shell (`eval`, `Invoke-Expression`) left its location. */
  adopt(child: Location): void {
    const [root] = child.frames;
    if (root !== undefined) {
      const moved = root.dir !== this.top.dir || root.stack.length > 0;
      // A search path the script cleared stays set here, as a variable before `eval` holds for the eval alone.
      Object.assign(this.top, {
        dir: root.dir,
        previous: root.previous,
        stack: [...root.stack],
        search: root.search === 'set' ? 'set' : this.top.search,
        homeMoved: this.top.homeMoved || root.homeMoved,
      });
      if (moved) {
        this.top.blocks.moved();
        if (this.unsureRun) {
          this.lose();
        }
      }
    }
  }

  /** Moves to a folder a launcher in a `dialect` line names, such as `env -C dir` or `-WorkingDirectory dir`. */
  moveTo(target: ShellWord, dialect: ShellDialect): void {
    this.change(this.folderOf(target, dialect));
  }

  /** The folder a target leads to from here, the search path aside; undefined when it is only known when the line runs. */
  private folderOf(target: ShellWord, dialect: ShellDialect): string | undefined {
    const { text, dynamic } = this.homeWord(target);
    return dynamic ? undefined : resolveDir(this.dir, shellPath(text, dialect, this.home), this.home, this.host);
  }

  /**
   * Applies a command if it changes the folder; false for any other command, and for one behind a prefix
   * that only a location following the search path reads (see {@link Location}).
   */
  apply(command: readonly ShellWord[], dialect: ShellDialect): boolean {
    if (dialect === 'bash' && this.top.search !== 'ignored') {
      const followed = this.follow(command);
      return this.move(followed, dialect, searchPathFor(followed.assignments) ?? this.top.search);
    }
    const bare: BareCommand = dialect === 'bash' ? bareCommand(command) : { words: command, assignments: [], unsure: false };
    if (bare.words.length === command.length) {
      return this.move(bare, dialect, 'ignored');
    }
    const before: Frame = { ...this.top, stack: [...this.top.stack] };
    const moved = this.move(bare, dialect, 'ignored');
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
        this.top.stack = this.unsureRun ? this.top.stack.map(() => undefined) : [];
      }
      return false;
    }
    const folderCommand = CHANGE_DIR[dialect].has(name) || PUSH_DIR[dialect].has(name) || POP_DIR[dialect].has(name);
    if (folderCommand) {
      this.top.blocks.moved();
    }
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
   * Takes what a bash command does to its shell's blocks and to the variables its folder commands read, and gives the
   * command past its keywords, for a location that follows the search path.
   */
  private follow(command: readonly ShellWord[]): BareCommand {
    const top = this.top;
    const unkeyed = unblocked(command);
    const block = top.blocks.read(unkeyed, this.run);
    this.unsureRun = block.unsure;
    if (block.undone) {
      this.lose();
    }
    top.inBlock ||= unkeyed.inBlock;
    const { words, assignments, unsure } = bareCommand(unkeyed.words);
    const after = searchPathAfter(assignments, words);
    if (after === 'set' || (after === 'clear' && !this.run.chained && !this.run.apart && !top.inBlock && !unsure)) {
      top.search = after;
    }
    top.homeMoved ||= maySet(HOME_FOLDER, assignments, words);
    if (maySet(PREVIOUS_FOLDER, assignments, words)) {
      // The next folder command sets it again.
      top.previous = undefined;
    }
    return { words, assignments, unsure: unsure || block.unsure };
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
    return this.folderOf(target, dialect);
  }

  private changeDir(args: readonly ShellWord[], dialect: ShellDialect, assignments: readonly ShellWord[], search: SearchPath): void {
    const target = this.target(args, dialect);
    const bound = new Set(assignments.map((word) => assignedName(word.text)));
    if ((target === null && bound.has('HOME')) || (target?.text === '-' && bound.has('OLDPWD'))) {
      // The command's own HOME or OLDPWD names the folder, not the ones the guard knows.
      this.change(undefined);
      return;
    }
    if (target === null) {
      // A bare `cd` goes home in bash; PowerShell's and cmd's keep (or only print) the folder.
      if (dialect === 'bash') {
        this.change(this.homeMoved ? undefined : this.home);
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
