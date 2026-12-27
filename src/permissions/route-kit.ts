import { REST_MARKER, type ParsedArgs } from '../cli/args.ts';
import { REGISTER_COMMANDS, REGISTER_POSTING_FLAGS } from '../automode/lines.ts';
import { KIT_NAME } from '../core/home.ts';
import { placeProgram, type ClientInstalls, type ClientSearch, type HomeClient, type WordAt } from '../exec/client-launch.ts';
import { readable, type CommandTable } from '../slash/plan.ts';
import { READ_ROUTE_COMMANDS } from './route-read.ts';

/**
 * The teamrig commands a sanctioned route may run (T679, security rulings C2 and C3). A line matches only as the CLI
 * itself reads it, with the CLI's own command table, so `rules forget` is never read as `rules` and a word, and an
 * unknown flag, a help request or a `--` is no match. The program word must start this install's own launcher (C2).
 */

/** What a teamrig route needs beyond the line's words. */
export interface KitContext {
  /** The CLI's command table, which reads the line as the CLI will. */
  readonly cli: CommandTable;
  /** True when a program word starts this install's own teamrig; see {@link ownClientOf}. */
  readonly ownClient: (word: string) => Promise<boolean>;
}

/** How a teamrig command is written to be a route. */
export interface KitShape {
  /** The commands it takes, as the CLI names them. */
  readonly commands: readonly string[];
  /** The flags and switches it may carry; undefined for every one the CLI gives the command. */
  readonly options: readonly string[] | undefined;
  /** Flags or switches that make a line no route: they make one of its commands write outside the team's files. */
  readonly refusedOptions?: readonly string[];
  /** `none`; `one` word not starting `-`; or `any`. */
  readonly positionals: 'none' | 'one' | 'any';
}

/** The teamrig routes. `deploy` is its pull form only: its `--targets`/`--what -- <cmd>` form runs a command. */
export const KIT_SHAPES = {
  merge: { commands: ['merge'], options: ['session', 'keep-remote', 'no-delete-local'], positionals: 'none' },
  deploy: { commands: ['deploy'], options: ['session', 'repo'], positionals: 'none' },
  /** Never `exec approve`, `exec run` or `exec dry-run` (C8). */
  execRequest: { commands: ['exec request'], options: ['session', 'file'], positionals: 'none' },
  /** Narrower than the CLI: no `--base`. */
  worktreeRemove: { commands: ['worktree remove'], options: ['session', 'delete-branch', 'dry-run'], positionals: 'one' },
  /**
   * The commands every session runs on the team's own files; an add that posts its GitHub issue is none. The read
   * route (route-read.ts) takes the reads, so no line matches both.
   */
  register: {
    commands: REGISTER_COMMANDS.filter((command) => !READ_ROUTE_COMMANDS.has(command)),
    options: undefined,
    refusedOptions: REGISTER_POSTING_FLAGS,
    positionals: 'any',
  },
} as const satisfies Readonly<Record<string, KitShape>>;

/** A path from the root of a drive or of the file system, as bash or Windows writes it. */
export const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/;

/** A teamrig line as the CLI reads it: its program word, and what the CLI parses from the words after it. */
export interface KitCall {
  readonly program: string;
  readonly parsed: ParsedArgs;
}

/**
 * The teamrig line `words` run, as the CLI reads it; undefined for a line the CLI refuses, a help request or a `--`.
 * Whether the program word starts this install's own teamrig is the caller's last check (`context.ownClient`), as it
 * may search the folders.
 */
export function kitCallOf(words: readonly string[], cli: CommandTable): KitCall | undefined {
  const [program, ...argv] = words;
  if (program === undefined || argv.includes(REST_MARKER)) {
    return undefined;
  }
  const parsed = readable(argv, cli);
  return parsed === undefined || parsed.help ? undefined : { program, parsed };
}

/** True when `words` run `shape` through this install's own teamrig. */
export async function matchesKit(shape: KitShape, words: readonly string[], context: KitContext): Promise<boolean> {
  const call = kitCallOf(words, context.cli);
  if (call === undefined || !shape.commands.includes(call.parsed.command)) {
    return false;
  }
  const { program, parsed } = call;
  const options = [...parsed.flags.keys(), ...parsed.switches];
  const allowed = shape.options;
  if (allowed !== undefined && !options.every((name) => allowed.includes(name))) {
    return false;
  }
  if (shape.refusedOptions?.some((name) => options.includes(name)) === true) {
    return false;
  }
  return positionalsFit(shape.positionals, parsed.positionals) && context.ownClient(program);
}

function positionalsFit(shape: KitShape['positionals'], positionals: readonly string[]): boolean {
  if (shape === 'any') {
    return true;
  }
  const [first, ...more] = positionals;
  return shape === 'none' ? first === undefined : first !== undefined && !first.startsWith('-') && more.length === 0;
}

/**
 * C2: a program word starts this install's own bash launcher when it is a bare `teamrig` that no folder the hook sees
 * holds before the plugin bin Claude Code appends, or names that launcher by its absolute path. The sh shim of the kit
 * home, which a session start puts on the user's PATH, counts as that launcher while it runs what this install ships
 * (`HomeClient`, T8143). A relative path, or any other install or entry, starts no route.
 */
export function ownClientOf(search: ClientSearch, installs: ClientInstalls, homeClient: HomeClient, at: WordAt): (word: string) => Promise<boolean> {
  return async (word) => {
    const bare = !/[\\/]/.test(word);
    if (bare ? word !== KIT_NAME : !ABSOLUTE.test(word)) {
      return false;
    }
    const placed = await placeProgram(word, at, search);
    if (placed.kind !== 'file') {
      return placed.kind === 'appended';
    }
    // The kit home's files are read last, and only for its sh shim, as each teamrig line of a tab asks this.
    return installs.isOwnLauncher(placed.path) || (homeClient.shimOf(placed.path) === 'sh' && (await homeClient.rootOf(placed.path)) !== undefined);
  };
}
