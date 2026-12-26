import type { CommandRun, Unblocked } from './search-path.ts';

/** A block the line has opened in a shell and not closed yet. */
interface Block {
  readonly opener: string;
  /** True while the commands read now may never run: a branch, a loop, a function's or a `case` branch's body. */
  skippable: boolean;
  /** True when the whole block may not run, or not in this shell, as it stands behind `&&`, `||` or `|`. */
  readonly chained: boolean;
  /** True once a command in it changed the folder. */
  moved: boolean;
}

/** What the blocks around a command say of a folder change. */
export interface BlockReading {
  /** True when the command may never run, or runs in a shell of its own, so its folder change may not hold here. */
  readonly unsure: boolean;
  /** True when it closes a block that changed the folder and that may not have run in this shell. */
  readonly undone: boolean;
}

/** Openers whose first commands run whenever the block does: a group, and the condition of an `if`. */
const RUNS_AT_ONCE: ReadonlySet<string> = new Set(['{', 'if']);
/** Openers whose commands may never run, or run more than once. */
const MAY_SKIP: ReadonlySet<string> = new Set(['while', 'until', 'for', 'select', 'case']);
/** Keywords after which an open block's commands depend on how a condition ended. */
const BRANCHES: ReadonlySet<string> = new Set(['then', 'elif', 'else', 'do']);
/** The openers each closing keyword ends. A `case` pattern (`fi|done)`) reads like a keyword and must close nothing. */
const CLOSES: ReadonlyMap<string, readonly string[]> = new Map([
  ['}', ['{']],
  ['fi', ['if']],
  ['done', ['while', 'until', 'for', 'select']],
  ['esac', ['case']],
]);

/** The blocks open in one bash shell, as its commands are read in order. A subshell starts with none: it runs or not as a whole. */
export class OpenBlocks {
  private readonly open: Block[] = [];
  /** True between a function's name or a `case` pattern and the block that is its body. */
  private body = false;

  /** Takes the keywords in front of the next command, and tells what its blocks say of it. */
  read({ keywords, words }: Unblocked, run: CommandRun): BlockReading {
    let undone = false;
    for (const keyword of keywords) {
      if (keyword === 'function' || keyword === 'coproc') {
        this.body = true;
      } else if (RUNS_AT_ONCE.has(keyword) || MAY_SKIP.has(keyword)) {
        this.open.push({ opener: keyword, skippable: this.body || MAY_SKIP.has(keyword), chained: run.chained, moved: false });
        this.body = false;
      } else if (BRANCHES.has(keyword)) {
        const top = this.open[this.open.length - 1];
        if (top !== undefined) {
          top.skippable = true;
        }
      } else {
        undone = this.close(keyword, run) || undone;
      }
    }
    // `function f` may stand on a line of its own, ahead of its `{`.
    this.body = run.opensBody || (this.body && words.length === 0);
    return { unsure: run.apart || keywords.includes('coproc') || this.open.some((block) => block.skippable), undone };
  }

  /** Notes that the command just read changed the folder. */
  moved(): void {
    for (const block of this.open) {
      block.moved = true;
    }
  }

  /** Closes the innermost block if `keyword` ends it; true when it changed the folder and may not have run in this shell. */
  private close(keyword: string, run: CommandRun): boolean {
    const top = this.open[this.open.length - 1];
    if (top === undefined || CLOSES.get(keyword)?.includes(top.opener) !== true) {
      return false;
    }
    this.open.pop();
    return top.moved && (top.chained || run.apart);
  }
}
