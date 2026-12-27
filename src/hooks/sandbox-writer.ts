import { HELP, HELP_FLAGS, VERSION } from '../cli/args.ts';
import { KIT_NAME } from '../core/home.ts';
import { isStaticWord, parseShell, type ShellCommand, type ShellDialect, type ShellParse, type ShellWord } from '../push-guard/tokenizer.ts';

/**
 * The sandbox writer's line check (T6012, security verdict T6013 C1-C2): on a host whose model shell cannot write the
 * kit home, the PreToolUse hook, which runs outside the sandbox, runs a model's `teamrig` call itself, as the session
 * the hook process proves, and hands the model the stored result. This module only decides what such a line is: one
 * plain `teamrig` command off a closed list, with each command's own closed flag list, taken; a `teamrig` run any
 * other way (a compound line, a prefix assignment, a wrapper, an expansion, a flag off the list, another session's
 * `--session`), refused and never cleaned up, so nothing else on the line leaves the sandbox; any other line, passed.
 */

/** What one allowed command may carry: flags that take a value and switches that take none. */
interface WriterCommand {
  readonly flags: readonly string[];
  readonly switches: readonly string[];
  /** Why the words, past the flag list, still ask for more than the caller may do through the writer; undefined when they do not. */
  readonly rule?: (tail: readonly string[], caller: WriterCaller) => string | undefined;
}

/** The value a line gives `flag`, or undefined when it gives none. */
function flagValue(tail: readonly string[], flag: string): string | undefined {
  const at = tail.indexOf(`--${flag}`);
  return at === -1 ? undefined : tail[at + 1];
}

/**
 * `team create` through the writer (W2, security D1 and D3): only a team's lead runs it, and the new team hangs under
 * that lead's own team, so no tree gains a team its lead did not make. `--project` is off the flag list: the new team
 * ties to the folder the caller works in, its own repo (D1).
 */
function teamCreateRule(tail: readonly string[], caller: WriterCaller): string | undefined {
  if (!caller.lead) {
    return `team create runs through the writer for a team's lead only; ask your lead to create the team`;
  }
  const parent = flagValue(tail, 'parent');
  if (parent === undefined) {
    return `team create needs --parent ${caller.team}: through the writer a new team hangs under the team its caller leads`;
  }
  return parent === caller.team ? undefined : `--parent ${parent} is not the team this session leads (${caller.team})`;
}

/** What `open` may carry through the writer (security verdict T6079 "Accepted"): no `--project` (D1), no `--prompt` (D5). */
const OPEN_COMMAND = { flags: ['terminal'], switches: ['resume'] } as const;

/**
 * `open` through the writer: only a team's lead runs it, and only for one session. Which team that session is on, and
 * whether it would start looser than its caller, the hook decides, as it reads the team configs (security E3).
 */
function openRule(tail: readonly string[], caller: WriterCaller): string | undefined {
  if (!caller.lead) {
    return `open runs through the writer for a team's lead only; ask your lead to open the session`;
  }
  return openTargetOf(tail) === undefined ? 'open takes one session' : undefined;
}

/** The one session an `open` line's words name, or undefined when they name none or more than one. */
export function openTargetOf(tail: readonly string[]): string | undefined {
  const [target, extra] = positionalsOf({ flags: [...OPEN_COMMAND.flags, ...Object.values(CALLER_FLAGS)], switches: OPEN_COMMAND.switches }, tail);
  return extra === undefined ? target : undefined;
}

/**
 * `rules write` through the writer (W2c, security T6013): only a team's lead runs it. The CLI writes only its caller's
 * own team's rules.md, refuses a size past a session start's and a secret, and logs the text before and after outside
 * the sandbox for the next daily meeting.
 */
function rulesWriteRule(_tail: readonly string[], caller: WriterCaller): string | undefined {
  return caller.lead ? undefined : `rules write runs through the writer for a team's lead only; ask your lead to change the team rules`;
}

/** What `hire` may carry through the writer. */
const HIRE_COMMAND = { flags: ['session', 'scope', 'reason', 'name', 'model', 'effort', 'review'], switches: ['yes'] } as const;

/** `hire` through the writer names one new session, whose restriction the hook then holds to its caller's (security E1). */
function hireRule(tail: readonly string[]): string | undefined {
  return hireTargetOf(tail) === undefined ? 'hire takes one session id' : undefined;
}

/** The one session id a `hire` line's words name, or undefined when they name none or more than one. */
export function hireTargetOf(tail: readonly string[]): string | undefined {
  const [target, extra] = positionalsOf({ flags: [...HIRE_COMMAND.flags, ...Object.values(CALLER_FLAGS)], switches: HIRE_COMMAND.switches }, tail);
  return extra === undefined ? target : undefined;
}

/** The task fields `add` and `update` share (src/cli/run.ts TASK_FIELDS). */
const TASK_FIELDS = ['title', 'description', 'owner', 'ref', 'priority', 'due', 'goals', 'week', 'after', 'size', 'type', 'class', 'level'];

/** The parts of a bug's review `set` takes (src/cli/run.ts REVIEW_FLAGS). */
const REVIEW_FLAGS = ['cause', 'how', 'prevent', 'harden', 'missed-test', 'missed-monitor', 'missed-log'];

/**
 * W1's commands: register and inbox data only (C1). Each list is a subset of the CLI's own, which a spec holds. Left
 * out on purpose: `add --issue`, `--issue-body` and `--issue-repo`, which write to GitHub, outside the sandbox's reach;
 * `inbox add --from`, which writes a line as no session; and every flag that names a path, so W1 reads no file (C5).
 * `approve` is the register's approval, never `exec approve`, which approves a privileged command. W2 adds the setup
 * commands, each with a {@link WriterCommand.rule} for what its caller may set up (security D1-D5).
 */
export const WRITER_COMMANDS: Readonly<Record<string, WriterCommand>> = {
  start: { flags: ['session'], switches: ['all'] },
  list: { flags: ['session', 'status', 'source', 'priority', 'due-before', 'week', 'goal', 'type'], switches: ['tree', 'all', 'parked', 'untriaged'] },
  show: { flags: ['session'], switches: ['tree', 'history'] },
  add: { flags: ['session', 'source', 'team', ...TASK_FIELDS, 'local', 'issue-later'], switches: ['critical'] },
  update: { flags: ['session', 'note', 'why', 'later', 'prepares', ...TASK_FIELDS], switches: ['pin', 'unpin', 'exempt', 'not-exempt', 'critical', 'not-critical', 'decided'] },
  set: {
    flags: [
      'session', 'status', 'note', 'evidence', 'skill', 'followups', 'waits', 'question', 'options', 'recommend', 'default', 'why-ask', 'gate', 'affects',
      'commit', 'run', 'proof', 'watch', 'met', 'due', 'ask', 'text', ...REVIEW_FLAGS,
    ],
    switches: ['one-commit', 'security', 'drop-approval'],
  },
  verify: { flags: ['session'], switches: [] },
  'subtask add': { flags: ['session', 'title'], switches: [] },
  'subtask done': { flags: ['session'], switches: [] },
  'subtask drop': { flags: ['session'], switches: [] },
  'subtask reopen': { flags: ['session'], switches: [] },
  'inbox add': { flags: ['session', 'to', 'text', 'wake', 'wake-by'], switches: [] },
  'inbox read': { flags: ['session'], switches: [] },
  files: { flags: ['session'], switches: ['notes'] },
  who: { flags: [], switches: [] },
  approve: { flags: ['session', 'note'], switches: ['decline'] },
  'team create': { flags: ['sessions', 'lead', 'parent'], switches: ['dry-run'], rule: teamCreateRule },
  /**
   * `hire` checks its caller is a lead, its policy and that the caller's host runs its model (src/hiring/plan.ts)
   * (D2, D3); the hook refuses one whose new session would start looser than its caller (E1). Off the list:
   * `--approved-by`, which stands for the owner's approval under `hiring.policy` owner and so is the owner's to give,
   * never a model's; `--burst`, a hire on the burst's budget (D5).
   */
  hire: { ...HIRE_COMMAND, rule: hireRule },
  /** `retire` refuses a role holder and any caller but a lead over the session (src/hiring/retire.ts, D3). */
  retire: { flags: ['session', 'to', 'no-handover', 'reason'], switches: ['yes'] },
  open: { ...OPEN_COMMAND, rule: openRule },
  'rules write': { flags: ['session', 'text'], switches: ['yes'], rule: rulesWriteRule },
};

/** The flags every command reads for its caller (src/cli/args.ts COMMON_FLAGS): through the writer, only the caller's own. */
const CALLER_FLAGS = { session: 'session', team: 'team' } as const;

/** The session the hook process proved, and the spellings of it a line may name. */
export interface WriterCaller {
  /** The caller's team. */
  readonly team: string;
  /** Every way a line may name the caller: its id, its name, `<team>/<id>`. */
  readonly sessions: readonly string[];
  /** True when the caller is its team's lead (`roles.lead`). */
  readonly lead: boolean;
}

/**
 * One allowed `teamrig` command: the hook runs `argv` (the words after the program) as the caller. `program` is the
 * word the line ran it by, so the rewritten call reads the result through the same program.
 */
export interface WriterTake {
  readonly kind: 'take';
  readonly command: string;
  readonly program: string;
  readonly argv: readonly string[];
}

/** A `teamrig` run the writer will not take: the call is refused with `reason`, never run in a cleaned-up form. */
export interface WriterRefuse {
  readonly kind: 'refuse';
  readonly reason: string;
}

/** No `teamrig` run: the line runs as it would without the writer. */
export interface WriterPass {
  readonly kind: 'pass';
}

/** What the writer does with a shell call, its take carrying `T`'s more. */
export type WriterLineOf<T extends WriterTake> = T | WriterRefuse | WriterPass;

/** What the writer does with a bound caller's shell call. */
export type WriterLine = WriterLineOf<WriterTake>;

/** The bootstrap's take (D4): `team create` of `team`, from a tab bound to no team. */
export interface BootstrapTake extends WriterTake {
  readonly team: string;
}

/** A leading `NAME=value` word, which sets a variable for the command instead of naming its program. */
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** Programs that run another program named in their words, whose line so runs `teamrig` too (C2). */
const WRAPPERS: ReadonlySet<string> = new Set([
  'env', 'call', '&', '.', 'cmd', 'start', 'pwsh', 'powershell', 'sh', 'bash', 'zsh', 'dash', 'exec', 'command', 'builtin', 'nohup', 'time', 'sudo',
  'xargs', 'invoke-expression', 'iex', 'start-process', 'npx', 'node',
]);

/** File endings a shell may add to a program's name on Windows, or a wrapper script's. */
const PROGRAM_ENDINGS = /\.(?:cmd|bat|exe|ps1|mjs|js|ts)$/i;

/** The bare name of a program word: its last path part, lowercased, without a launcher's ending. */
function programName(text: string): string {
  const last = text.split(/[\\/]/).pop() ?? text;
  return last.toLowerCase().replace(PROGRAM_ENDINGS, '');
}

/** True when a word runs teamrig where a program stands, or holds a line that starts with it (`cmd /c "teamrig add"`). */
function namesKit(word: ShellWord): boolean {
  const [head = ''] = word.text.trim().split(/\s+/);
  return programName(head) === KIT_NAME;
}

/** The first word that names the program: past leading assignments. */
function programIndex(words: readonly ShellWord[]): number {
  const index = words.findIndex((word) => !ASSIGNMENT.test(word.text));
  return index === -1 ? words.length : index;
}

/** True when the command runs teamrig: as its program, after an assignment, or through a wrapper. */
function runsKit(command: ShellCommand): boolean {
  const { words } = command;
  const at = programIndex(words);
  const program = words[at];
  if (program === undefined) {
    return false;
  }
  if (namesKit(program)) {
    return true;
  }
  return WRAPPERS.has(programName(program.text)) && words.slice(at + 1).some(namesKit);
}

/** True when the word's text is its value in `dialect`: nothing in it is known only when the shell runs it. */
function staticIn(word: ShellWord, dialect: ShellDialect): boolean {
  return dialect === 'bash' ? isStaticWord(word) : !word.dynamic && word.string !== true;
}

/**
 * The words of `parse` when it is one plain command with nothing around it, else undefined. `subshells` is the one
 * grouping it may sit in: none for a line read one way, its reading's own mark for one reading of several.
 */
function plainWordsOf(parse: ShellParse, dialect: ShellDialect, subshells: readonly number[]): readonly string[] | undefined {
  const [only, extra] = parse.commands;
  const plain =
    parse.complete &&
    !parse.skipped &&
    !parse.bindingsUnclear &&
    parse.unreadBodies.length === 0 &&
    parse.readings === undefined &&
    only !== undefined &&
    extra === undefined &&
    only.nesting === 0 &&
    only.subshells.length === subshells.length &&
    only.subshells.every((id, at) => id === subshells[at]) &&
    only.redirections.length === 0 &&
    only.stdin === undefined &&
    only.terminator === '' &&
    only.words.every((word) => staticIn(word, dialect));
  return plain ? only.words.map((word) => word.text) : undefined;
}

/** The items of a command's words with every comma list split: `lead,ui` and `lead ui` give the same items. */
function commaItemsOf(words: readonly string[]): string {
  return JSON.stringify(words.flatMap((word) => word.split(',')).filter((item) => item !== ''));
}

/**
 * The words of the one plain command `parse` runs, or undefined. Where the shell's readings differ only in how they
 * group a comma list, such as PowerShell's `--sessions lead,ui` (one word on 5.1's native line, two items to a cmdlet,
 * T6224), it gives the reading that keeps each list one word, as the CLI reads a list. That is safe because the writer
 * runs the words itself and no shell's reading of them ever runs; readings that differ in anything else are refused.
 */
function plainWords(parse: ShellParse, dialect: ShellDialect): readonly string[] | undefined {
  if (parse.readings === undefined) {
    return plainWordsOf(parse, dialect, []);
  }
  const lists: (readonly string[])[] = [];
  for (const [at, reading] of parse.readings.entries()) {
    const words = plainWordsOf(reading, dialect, [-1 - at]);
    if (words === undefined) {
      return undefined;
    }
    lists.push(words);
  }
  const [first] = lists;
  if (first === undefined || lists.some((words) => commaItemsOf(words) !== commaItemsOf(first))) {
    return undefined;
  }
  const fewest = Math.min(...lists.map((words) => words.length));
  const [kept, other] = [...new Set(lists.filter((words) => words.length === fewest).map((words) => JSON.stringify(words)))];
  return kept === undefined || other !== undefined ? undefined : lists.find((words) => JSON.stringify(words) === kept);
}

/** The refusal of a line that runs teamrig some way the writer does not take, saying `why`. */
export function writerRefusal(why: string): WriterLine & { readonly kind: 'refuse' } {
  return { kind: 'refuse', reason: `${KIT_NAME} sandbox writer: ${why}. Do not retry this line; run ${KIT_NAME} alone on its line, every word plain.` };
}

/** The command a line's words name, two words before one, as the CLI reads it (src/cli/args.ts commandOf). */
function commandOf(argv: readonly string[]): { readonly name: string; readonly spec: WriterCommand; readonly tail: readonly string[] } | undefined {
  const [first = '', second] = argv;
  const pair = WRITER_COMMANDS[`${first} ${second ?? ''}`];
  if (second !== undefined && pair !== undefined) {
    return { name: `${first} ${second}`, spec: pair, tail: argv.slice(2) };
  }
  const single = WRITER_COMMANDS[first];
  return single === undefined ? undefined : { name: first, spec: single, tail: argv.slice(1) };
}

/**
 * Why the command's words break its closed flag list or name another caller (C1), or undefined when they keep it. A
 * caller bound to no team (undefined) may name no caller at all.
 */
function flagProblem(name: string, spec: WriterCommand, tail: readonly string[], caller: WriterCaller | undefined): string | undefined {
  for (let index = 0; index < tail.length; index += 1) {
    const token = tail[index] ?? '';
    if (!token.startsWith('--')) {
      continue;
    }
    const flag = token.slice(2);
    if (spec.switches.includes(flag)) {
      continue;
    }
    const callerFlag = caller !== undefined && (flag === CALLER_FLAGS.session || flag === CALLER_FLAGS.team);
    if (!spec.flags.includes(flag) && !callerFlag) {
      return `${name} takes no ${token} through the writer`;
    }
    const value = tail[index + 1];
    if (value === undefined || value.startsWith('--')) {
      return `${token} needs a value`;
    }
    if (flag === CALLER_FLAGS.session && !(caller?.sessions.includes(value) ?? false)) {
      return `--session ${value} is not this session: the writer runs every command as the session the hook proved`;
    }
    if (flag === CALLER_FLAGS.team && value !== caller?.team) {
      return `--team ${value} is not this session's team`;
    }
    index += 1;
  }
  return undefined;
}

/** A line that runs teamrig as one plain command: the program word it ran it by and the words after it. */
interface KitRun {
  readonly kind: 'run';
  readonly program: string;
  readonly argv: readonly string[];
}

/**
 * The teamrig run in `command`: passed when it runs none or one that only prints ({@link printsOnly}), refused unless it runs one plain command led by the kit's
 * own program (a bare `teamrig` or one of `programs`), else that run's words.
 */
function kitRunOf(command: string, dialect: ShellDialect, programs: readonly string[]): KitRun | WriterRefuse | WriterPass {
  const parse = parseShell(command, dialect);
  if (!parse.commands.some(runsKit) && !(parse.readings ?? []).some((reading) => reading.commands.some(runsKit))) {
    return { kind: 'pass' };
  }
  const words = plainWords(parse, dialect);
  if (words === undefined) {
    return writerRefusal('this line runs more than one plain command, or a word only the shell knows (a variable, a substitution, a glob, a redirection)');
  }
  const [program, ...argv] = words;
  if (program === undefined || (program !== KIT_NAME && !programs.includes(program))) {
    return writerRefusal(`${program ?? 'the program'} is not how the writer runs ${KIT_NAME}: an assignment, a wrapper or another spelling leads the line`);
  }
  return printsOnly(argv) ? { kind: 'pass' } : { kind: 'run', program, argv };
}

/**
 * True when `argv` only prints the usage, the version or one command's help: `help`, `version` and their flags first,
 * or `--help` after plain words only (`set --help`, `inbox add -h`), as src/cli/run.ts runCli and src/cli/args.ts
 * parseArgs read them, before they read or write any file. Such a run passes: it runs in the sandbox as typed, so a
 * tab bound to no team, or a bound one, can read the version and the help before anything else (T6198).
 */
function printsOnly(argv: readonly string[]): boolean {
  const [first = ''] = argv;
  if (HELP.has(first) || VERSION.has(first)) {
    return true;
  }
  const helpAt = argv.findIndex((word) => HELP_FLAGS.has(word));
  return helpAt > 0 && argv.slice(0, helpAt).every((word) => !word.startsWith('-'));
}

/**
 * What the writer does with a shell call's `command` in `dialect`, for `caller`. `programs` are the spellings of the
 * kit's own program besides a bare `teamrig`, such as its resolved path. A line that runs no teamrig, or one that only
 * prints the help or the version, passes; one that
 * runs it as one plain command off {@link WRITER_COMMANDS}, within its flags, is taken; every other teamrig run is
 * refused.
 */
export function writerLineOf(command: string, dialect: ShellDialect, caller: WriterCaller, programs: readonly string[]): WriterLine {
  const run = kitRunOf(command, dialect, programs);
  if (run.kind !== 'run') {
    return run;
  }
  const found = commandOf(run.argv);
  if (found === undefined) {
    return writerRefusal(`${run.argv.slice(0, 2).join(' ') || 'no command'} is not a command the writer runs; it takes ${Object.keys(WRITER_COMMANDS).join(', ')}`);
  }
  const problem = flagProblem(found.name, found.spec, found.tail, caller) ?? found.spec.rule?.(found.tail, caller);
  return problem === undefined ? { kind: 'take', command: found.name, program: run.program, argv: run.argv } : writerRefusal(problem);
}

/** The one command a tab bound to no team may run through the writer (D4). */
const BOOTSTRAP_NAME = 'team create';

/** What the bootstrap may carry: no --parent (a new top-level team) and no --project (the tab's own folder, D1). */
const BOOTSTRAP_COMMAND: WriterCommand = { flags: ['sessions', 'lead'], switches: ['dry-run'] };

/** The words of `tail` that are neither a flag nor a flag's value, read against `spec`. */
function positionalsOf(spec: WriterCommand, tail: readonly string[]): string[] {
  const words: string[] = [];
  for (let index = 0; index < tail.length; index += 1) {
    const token = tail[index] ?? '';
    if (!token.startsWith('--')) {
      words.push(token);
    } else if (spec.flags.includes(token.slice(2))) {
      index += 1;
    }
  }
  return words;
}

/**
 * What the writer does with a shell call from a tab bound to no team, in a folder tied to none (security D4): its one
 * bootstrap, `team create <team>` of a new top-level team on the tab's own folder, which the hook then binds the tab
 * to as that team's lead, is taken; a run that only prints the help or the version passes, as it binds nothing; every
 * other teamrig run is refused, so no other command ever binds a tab.
 */
export function bootstrapLineOf(command: string, dialect: ShellDialect, programs: readonly string[]): WriterLineOf<BootstrapTake> {
  const run = kitRunOf(command, dialect, programs);
  if (run.kind !== 'run') {
    return run;
  }
  const [first = '', second = ''] = run.argv;
  if (`${first} ${second}` !== BOOTSTRAP_NAME) {
    return writerRefusal(`this tab is bound to no team, so through the writer it runs only ${BOOTSTRAP_NAME} <team> --sessions <ids>, which makes a new team of this folder with this tab its lead`);
  }
  const tail = run.argv.slice(2);
  const problem = flagProblem(BOOTSTRAP_NAME, BOOTSTRAP_COMMAND, tail, undefined);
  if (problem !== undefined) {
    return writerRefusal(`${problem}: from a tab bound to no team, ${BOOTSTRAP_NAME} makes a new top-level team of this folder only`);
  }
  const [team, extra] = positionalsOf(BOOTSTRAP_COMMAND, tail);
  if (team === undefined || extra !== undefined) {
    return writerRefusal(`${BOOTSTRAP_NAME} takes one team name`);
  }
  return { kind: 'take', command: BOOTSTRAP_NAME, program: run.program, argv: run.argv, team };
}
