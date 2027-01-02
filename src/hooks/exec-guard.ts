import { ENV } from '../core/home.ts';
import { agentWriteRefusal, PERSON_WRITERS, SETTINGS_WRITER_WORDS, SETTINGS_WRITERS, WRITE_SWITCH } from '../core/settings-writers.ts';
import type { ClientCheck } from '../exec/client-integrity.ts';
import { placeProgram, placeScript, type ClientFile, type ClientInstalls, type ClientSearch, type WordAt } from '../exec/client-launch.ts';
import { PACKAGE_STARTERS } from '../package-guard/packaged.ts';
import { runsOf, type LineRuns, type OpaqueRun, type ProgramRun, type ProgramsContext } from '../package-guard/programs.ts';
import { programName } from '../push-guard/launchers.ts';
import type { HookEvent, HookReply, SessionVariables } from '../ports/host/index.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { ghReadRefusals } from './gh-read-refusals.ts';
import { ghWriteRefusals, type GhWriteEnv } from './gh-write-refusals.ts';
import { publicTextWarnings, type PublicTextEnv } from '../public-text/gh-check.ts';
import { heldBack } from './permission.ts';
import { rawGitHints, rawGitRefusals } from './raw-routes.ts';
import { changesVariable } from '../package-guard/variable-change.ts';

/**
 * The exec guard (T755, spec §7): an agent tab may run a `teamrig exec` review (approve, refuse, escalate) only as
 * itself. The allow line `Bash(teamrig exec *)` lets every exec command through unasked, and the CLI takes the
 * reviewer from `--session`, self-declared, so without this guard any tab could approve its own request as the
 * security reviewer or the owner. The owner never reviews through a tool call: they review in their own terminal, or
 * type `/teamrig exec approve R<n> --session <owner>` in a tab, which the mod runs without a PreToolUse hook. A teamrig
 * call with a word only known when it runs that decides whether it reviews, or as whom, is refused: its subcommand
 * too (`teamrig "$G" approve R1`, or `f(){ teamrig "$@"; }; f exec approve ...`), as reviews are not signed (T1780).
 * So is a line whose shell takes its commands from a pipe (`echo ... | bash`, `... | iex`), whatever feeds it, as a
 * pipe can carry a review the line never shows (T1855); a heredoc it reads is judged as written.
 *
 * It also pins the client (spec §2.2, phase 1): every `teamrig exec` call, whatever its command, runs only through an
 * install of this plugin whose files are the ones its build hashed, as phase 1 runs an approved request inside that
 * client. The guard places the file a call starts as its shell would (T803): a path the line writes, or the first
 * `teamrig` the shell's PATH search finds, where a `~/bin/teamrig` wins over the plugin bin the Bash tool appends
 * last; a call through a program only known when it runs (`$T exec ...`) is refused, as no file can be checked.
 *
 * It refuses every `teamrig owner` call too (T1298): `owner note`, `owner next`, `owner wake`, `owner decide`,
 * `owner later` (T4078) and `owner enrol` (T6015) write, wake or make a key as the
 * owner (register.ownerSource) whoever runs them, so only the owner's own routes run them: the pane, their own terminal, or
 * `/teamrig owner ...` typed in a tab, which the mod runs as a write only when the person types it. Like the review
 * check, it reads only a Bash or PowerShell tool call: a script the agent writes that starts the CLI is no such call.
 *
 * And it refuses every `teamrig hook <name>` call (T3081): a hook takes who it runs for, and which tab, from the
 * stdin whoever runs it writes, so only Claude Code's hooks and the teamrig mod run them; a hook is proved in a test,
 * or by a script on a scratch kit home.
 *
 * And raw `gh` only reads on the team's GitHub repositories (T4819, hooks/gh-write-refusals.ts): a write there is
 * refused, naming the teamrig command that writes it with the team's saved key.
 */

/** The `teamrig exec` commands that decide a request. */
export const REVIEW_ACTIONS: ReadonlySet<string> = new Set(['approve', 'refuse', 'escalate']);

/** Every `teamrig exec` command, by which a call through an unknown program reads as a teamrig call, not as `docker exec`. */
export const EXEC_COMMANDS: ReadonlySet<string> = new Set(['request', 'dry-run', ...REVIEW_ACTIONS, 'run', 'status', 'node-pin']);

/** Every `teamrig owner` command, by which a call through an unknown program reads as a teamrig call. */
export const OWNER_COMMANDS: ReadonlySet<string> = new Set(['note', 'next', 'wake', 'decide', 'later', 'enrol', 'pin']);

/** Every `teamrig hook` command, by which a call through an unknown program reads as a teamrig call, not as `git hook run`. */
export const HOOK_COMMANDS: ReadonlySet<string> = new Set([
  'after',
  'clear-claim',
  'clear-dir',
  'cold-send',
  'compact-check',
  'db-write-guard',
  'effort-writeback',
  'exec-guard',
  'failed-send',
  'guards',
  'hand-trace',
  'helper-gate',
  'inbox-reminder',
  'install-guard',
  'loop-nudge',
  'meeting-due',
  'meeting-panel',
  'missing-cli',
  'needs-you',
  'needs-you-focus',
  'package-guard',
  'pass-record-guard',
  'picker-guard',
  'pre-compact',
  'prompt-refuse',
  'push-guard',
  'readonly-allow',
  'refresh-mid',
  'refresh-wake',
  'restore-track',
  'route-allow',
  'route-reminder',
  'secret-guard',
  'secret-redact',
  'service-role-guard',
  'session-start',
  'slash-command',
  'stop',
  'subagent-start',
  'subagent-stop',
  'tab-status',
  'tool-end',
  'update-apply',
  'update-check',
  'update-dismiss',
  'wake-check',
  'wake-dropped',
  'wake-lines',
]);

/** Who the tab runs as, read only once a line holds a review. */
export type TabIdentity =
  | {
      readonly kind: 'bound';
      /** The tab's team session id. */
      readonly session: string;
      /** The owner's marker (register.ownerSource), which a tool call never reviews as. */
      readonly owner: string;
      /** The session id a `--session` word names, or undefined when it names none of the team. */
      readonly idOf: (name: string) => string | undefined;
    }
  | { readonly kind: 'unbound'; readonly why: string };

export interface ExecGuardEnv {
  /** The folder to read the line from when the payload names none. */
  readonly cwd: string;
  readonly home: string;
  readonly identity: () => Promise<TabIdentity>;
  /** The installs a call may start: the hook's own, and the other versions beside it in the plugin cache. */
  readonly installs: ClientInstalls;
  /** The file a shell starts for a bare `teamrig`, by its PATH search. */
  readonly search: ClientSearch;
  /** An install's client against its build's list, read once per install a line's `teamrig exec` calls start. */
  readonly checkClient: (root: string) => Promise<ClientCheck>;
  /** The team's GitHub repositories and where a raw `gh` write lands, for the check that refuses one there. */
  readonly ghWrites: GhWriteEnv;
  /** The public-text check on raw gh writes (#3599), set only when the team's `publicText.enabled` is on. */
  readonly publicText?: PublicTextEnv;
  /**
   * The variables every shipped host and the running one tell a session by. A line that changes a mark of an agent's
   * run is refused, as the checks kept for the person read the marks; one that changes a variable naming the session
   * or its folder steers a bind, as `$TEAMRIG_SESSION` does.
   */
  readonly sessionVariables: SessionVariables;
  /** The mark that shows the hook's own run to be an agent's, where one is set: a settings writer's refusal names it. */
  readonly agentMark: string | undefined;
}

/** A review a line runs: its action and every `--session` value it names. */
interface ReviewCall {
  readonly kind: 'review';
  readonly action: string;
  readonly sessions: readonly string[];
}

/** A `teamrig exec` call that decides no request (request, status, run and the rest): only the client pin applies. */
interface PlainCall {
  readonly kind: 'plain';
}

/** A teamrig call the guard cannot read: a word that decides whether it reviews, or as whom, is only known when it runs. */
interface UnreadableCall {
  readonly kind: 'unreadable';
}

/** A `teamrig owner` call, which acts as the owner whoever runs it: refused whatever its client. */
interface OwnerCall {
  readonly kind: 'owner';
  /** Its command when the line names one the CLI has, else undefined. */
  readonly action: string | undefined;
}

/**
 * A settings writer's write or a person writer's run (src/core/settings-writers.ts): a permission only the owner
 * changes, or a key only the person saves, refused whatever its client.
 */
interface SettingsCall {
  readonly kind: 'settings';
  /** Its words, `permissions trim` or `key add`, or only the group when the action is only known when it runs. */
  readonly command: string;
}

/** A `teamrig hook` call, which takes who it runs for from the stdin its caller writes: refused whatever its client. */
interface HookCall {
  readonly kind: 'hook';
  /** Its hook when the line names one the CLI has, else undefined. */
  readonly name: string | undefined;
}

type GuardedCall = ReviewCall | PlainCall | UnreadableCall | OwnerCall | SettingsCall | HookCall;

/**
 * teamrig's entry scripts when a line runs one, through node or any other script host (`tsx`, `bun`, `npx tsx`): the
 * CLI (`<plugin>/dist/cli/main.js exec ...`) and the guard entry beside it (`cli/guard-main.js`), which hands its words
 * to the same CLI (T3069). The extension is optional, as Node finds `cli/main` as `cli/main.js` (T3069).
 */
const CLI_ENTRY = /[\\/]cli[\\/](?:guard-)?main(?:\.[cm]?[jt]s)?$/i;

/** A word that names the teamrig CLI, a package runner's version spec included: `teamrig`, `teamrig@latest`. */
const TEAMRIG_SPEC = /^teamrig(?:@[^\\/]*)?$/;

/**
 * The word that names a call's client: a program word (`teamrig`, `C:/kit/bin/teamrig`), the entry script a program
 * runs, a word only known when it runs, or a package runner that finds teamrig itself.
 */
export interface ClientWord {
  readonly kind: 'program' | 'script' | 'opaque' | 'runner';
  readonly word: ShellWord;
}

/** How a run starts the teamrig CLI: the word naming its client, and the words it hands the CLI. */
export interface TeamrigLaunch {
  readonly client: ClientWord;
  readonly words: readonly ShellWord[];
}

/** True when the words a program only known when it runs takes read as a command of the teamrig group: `exec approve`, `exec "$CMD"`. */
export function startsGroup(words: readonly ShellWord[], name: string, commands: ReadonlySet<string>): boolean {
  const [group, command] = words;
  return group !== undefined && !group.dynamic && group.text === name && command !== undefined && (command.dynamic || commands.has(command.text));
}

/** True when the words read as a teamrig exec command. */
function startsExec(words: readonly ShellWord[]): boolean {
  return startsGroup(words, 'exec', EXEC_COMMANDS);
}

/** True when the words read as a teamrig owner command. */
function startsOwner(words: readonly ShellWord[]): boolean {
  return startsGroup(words, 'owner', OWNER_COMMANDS);
}

/**
 * The settings writer the words write with, or undefined when they run none or only its preview: its group, an action
 * of it or one only known when it runs, and `--yes` or a word only known when it runs after them. A person writer
 * (`key add`), which writes on every run, needs no `--yes` (T5234).
 */
function settingsWriteOf(words: readonly ShellWord[]): string | undefined {
  const [group, action, ...tail] = words;
  const person = group === undefined || group.dynamic ? undefined : PERSON_WRITERS.get(group.text);
  if (group !== undefined && person !== undefined && action !== undefined) {
    return action.dynamic ? group.text : person.actions.has(action.text) ? `${group.text} ${action.text}` : undefined;
  }
  if (group !== undefined && !group.dynamic && SETTINGS_WRITER_WORDS.has(group.text)) {
    return words.slice(1).some(writesWord) ? group.text : undefined;
  }
  const actions = group === undefined || group.dynamic ? undefined : SETTINGS_WRITERS.get(group.text);
  if (group === undefined || actions === undefined || action === undefined || !(action.dynamic || actions.has(action.text))) {
    return undefined;
  }
  return tail.some(writesWord) ? (action.dynamic ? group.text : `${group.text} ${action.text}`) : undefined;
}

/** True when a word after a settings writer's command turns its preview into its write: `--yes`, or one only known when it runs. */
function writesWord(word: ShellWord): boolean {
  return word.dynamic || word.text === `--${WRITE_SWITCH}`;
}

/** True when the words read as a settings writer's write. */
function writesSettings(words: readonly ShellWord[]): boolean {
  return settingsWriteOf(words) !== undefined;
}

/** True when the words read as a teamrig hook command. */
function startsHook(words: readonly ShellWord[]): boolean {
  return startsGroup(words, 'hook', HOOK_COMMANDS);
}

/** True when the words read as a command this guard checks, so a call through node and a script only known when it runs is one. */
function startsGuarded(words: readonly ShellWord[]): boolean {
  return startsExec(words) || startsOwner(words) || writesSettings(words) || startsHook(words);
}

/** The command of `group` the words name after it, or undefined when they name none the CLI has, or one only known when it runs. */
function commandOf(words: readonly ShellWord[], commands: ReadonlySet<string>): string | undefined {
  const command = words[1];
  return command === undefined || command.dynamic || !commands.has(command.text) ? undefined : command.text;
}

/** The owner command the words name after `owner`. */
function ownerActionOf(words: readonly ShellWord[]): string | undefined {
  return commandOf(words, OWNER_COMMANDS);
}

/** The hook the words name after `hook`. */
function hookNameOf(words: readonly ShellWord[]): string | undefined {
  return commandOf(words, HOOK_COMMANDS);
}

/**
 * True when the words start a command that binds the tab to a session, `start` or `inbox read`: the CLI marks the
 * tab with the session it names, by `--session` or `$TEAMRIG_SESSION`. It finds them after any program's words.
 */
function startsBind(words: readonly ShellWord[]): boolean {
  const [group, command] = words;
  return group?.dynamic === false && (group.text === 'start' || (group.text === 'inbox' && command?.dynamic === false && command.text === 'read'));
}

/**
 * The delivery commands (T5375): each lands a session's own work and checks who may by the caller it names, by
 * `--session` or `$TEAMRIG_SESSION`, so a tab runs them only as its own session, like a bind.
 */
export const DELIVERY_COMMANDS: ReadonlySet<string> = new Set(['merge', 'pr approve', 'pr merge', 'issue migrate', 'ci rerun']);

/**
 * The delivery command the words start, or undefined when they start none. Its words must be written out: any
 * program's words are read (`guardedStartOf`), so `git merge "$B"` and `gh pr merge "$N"` read as one too, and only
 * what names the caller may refuse those.
 */
function deliveryCommandOf(words: readonly ShellWord[]): string | undefined {
  const [group, command] = words;
  if (group === undefined || group.dynamic) {
    return undefined;
  }
  if (DELIVERY_COMMANDS.has(group.text)) {
    return group.text;
  }
  const pair = command === undefined || command.dynamic ? undefined : `${group.text} ${command.text}`;
  return pair !== undefined && DELIVERY_COMMANDS.has(pair) ? pair : undefined;
}

/** True when the words start a delivery command. */
function startsDelivery(words: readonly ShellWord[]): boolean {
  return deliveryCommandOf(words) !== undefined;
}

/**
 * What starts a command a tab runs only as its own session, each scanned for on its own: a scan takes the first start
 * it finds, so one scan for both would let a delivery word earlier on the line (`--setenv merge x`) hide a bind after
 * it, which a dynamic word leaves unread where a delivery's never would be (T5375 F1).
 */
const OWN_SESSION_STARTS: readonly ((words: readonly ShellWord[]) => boolean)[] = [startsBind, startsDelivery];

/**
 * A call a line runs that acts as the tab's session: its command, whether it binds the tab (else it is a delivery
 * command), every written-out `--session` value it names, and whether a word that may name its session is only
 * known when it runs.
 */
interface OwnSessionCall {
  readonly command: string;
  readonly binds: boolean;
  readonly sessions: readonly string[];
  readonly unread: boolean;
}

/** Each `--session` value the words name, read as the CLI reads them: only `--session <name>` names a session. */
function sessionValuesOf(words: readonly ShellWord[]): readonly ShellWord[] {
  return words.flatMap((word, index) => {
    const value = words[index + 1];
    return word.text === '--session' && value !== undefined ? [value] : [];
  });
}

/**
 * The call a teamrig call's words run that acts as the tab's session, or undefined when they run none. An `inbox`
 * command only known when it runs may be `read`, so it counts as a bind, and any word of a bind only known when it
 * runs leaves it unread; a delivery command is unread only by a `--session` value only known when it runs.
 */
function ownSessionCallOf(words: readonly ShellWord[]): OwnSessionCall | undefined {
  const [group, command] = words;
  const start = group?.dynamic === false && group.text === 'start';
  const inbox = group?.dynamic === false && group.text === 'inbox' && command !== undefined && (command.dynamic || command.text === 'read');
  const values = sessionValuesOf(words);
  const sessions = values.filter((value) => !value.dynamic).map((value) => value.text);
  if (start || inbox) {
    return { command: start ? 'teamrig start' : 'teamrig inbox read', binds: true, sessions, unread: words.some((word) => word.dynamic) };
  }
  const delivery = deliveryCommandOf(words);
  return delivery === undefined ? undefined : { command: `teamrig ${delivery}`, binds: false, sessions, unread: values.some((value) => value.dynamic) };
}

/** True when the guard must read the tab's session to judge the call: it names a session, hides one, or a variable steers it. */
function needsIdentity(call: OwnSessionCall, steered: readonly string[]): boolean {
  return call.unread || call.sessions.length > 0 || steered.length > 0;
}

/**
 * Why the guard refuses a call that acts as the tab's session from a bound tab, or undefined when it runs as the
 * tab's own session. A tab reads its inbox and starts only as itself (T3081), so a tool call can never move it to
 * another session, and runs a delivery command only as itself (T5375), so the who-may check behind it reads the tab's
 * own name, whichever client runs it. `steered` names the variables the line changes that the CLI reads the session
 * by (`$TEAMRIG_SESSION`, and each one a host names its session or its folder with). A tab no mark binds yet has no
 * session to hold the call to: it binds freely, as that is how it first binds, and a delivery command there keeps
 * the CLI's own checks.
 */
function ownSessionRefusalOf(call: OwnSessionCall, identity: TabIdentity, steered: readonly string[]): string | undefined {
  if (identity.kind === 'unbound') {
    return undefined;
  }
  const command = `\`${call.command}\``;
  const own = `--session ${identity.session}`;
  const rule = call.binds ? 'a tab reads its inbox and starts only as its own session' : "a session runs teamrig's delivery commands only as itself";
  if (call.unread) {
    const which = call.binds ? 'which session it binds this tab to' : 'which session it runs as';
    return `${command} here has a word only known when it runs, so the guard cannot tell ${which}; write it out (${own}).`;
  }
  const other = call.sessions.find((named) => {
    const id = identity.idOf(named);
    return id !== undefined && id !== identity.session;
  });
  if (other !== undefined) {
    return `${command} names --session ${other}, but this tab is ${identity.session}'s; ${rule} (${own}).`;
  }
  if (steered.length > 0) {
    const changed = steered.map((name) => `$${name}`).join(', ');
    const what = call.binds ? 'what the CLI binds the tab by' : 'what the CLI reads the caller by';
    return `${command} runs on a line that changes ${what} (${changed}); name this tab's own (${own}) and leave the line's variables as they are.`;
  }
  return undefined;
}

/** A guarded command's words in a command, and the word before them, which names the client that runs them. */
interface GuardedStart {
  readonly client: ShellWord;
  readonly words: readonly ShellWord[];
  /** True when the client is the command's own program word. */
  readonly own: boolean;
}

/**
 * Where a command `guarded` reads starts in a command's words, given as its program word and arguments, from the
 * argument `from` on (T3069): any program may be the CLI, so a renamed copy (`./x exec approve`), a script of any
 * name (`node C:/tmp/x.js exec approve`) or a package of any name (`npx git+https://... exec status`) is a call. A
 * command written out only when the word naming the client is the teamrig CLI or only known when it runs, so
 * `kubectl exec "$POD"` and `docker compose exec "$SERVICE"` are none; a renamed copy given a command only known when
 * it runs goes unread.
 */
function guardedStartOf(program: ShellWord, args: readonly ShellWord[], from: number, guarded: (words: readonly ShellWord[]) => boolean): GuardedStart | undefined {
  const all = [program, ...args];
  for (let index = from + 1; index < all.length; index += 1) {
    const client = all[index - 1];
    const words = all.slice(index);
    const writtenOut = words[1]?.dynamic === false;
    const named = client !== undefined && !client.dynamic && TEAMRIG_SPEC.test(programName(client.text));
    // A one-word command is every package manager's too (`apt-get install --yes`, `"$PM" install "$PKG"`), so it is
    // read only after a client named teamrig.
    const oneWord = words[0] !== undefined && !words[0].dynamic && SETTINGS_WRITER_WORDS.has(words[0].text);
    const reads = oneWord ? named : writtenOut || client?.dynamic === true || named;
    if (client !== undefined && guarded(words) && reads) {
      return { client, words, own: index === 1 };
    }
  }
  return undefined;
}

/** The guarded command's words in a command whose program is only known when it runs, anywhere they start (T3069). */
export function opaqueGuardedWords(run: OpaqueRun, guarded: (words: readonly ShellWord[]) => boolean): readonly ShellWord[] | undefined {
  return guardedStartOf(run.program, run.args, 0, guarded)?.words;
}

/**
 * How a run starts the teamrig CLI, or undefined when it does not: by name; by any program and teamrig's entry script;
 * or by any program, its words read from wherever a command `guarded` reads starts (`guardedStartOf`). A package
 * runner or a version manager, or a program one starts, finds its program on a PATH of its own or fetches it (`npx
 * teamrig`, `npx -c "teamrig ..."`, `volta run teamrig`), so its teamrig may be no install of this plugin (T3069):
 * its client is the runner.
 */
export function teamrigLaunchOf(run: ProgramRun, guarded: (words: readonly ShellWord[]) => boolean): TeamrigLaunch | undefined {
  const starter = PACKAGE_STARTERS.has(run.name) ? run.program : undefined;
  const runner = run.packageRunner ?? starter;
  if (run.name === 'teamrig' || run.name === 'teamrig.ps1') {
    return { client: runner === undefined ? { kind: 'program', word: run.program } : { kind: 'runner', word: runner }, words: run.args };
  }
  const entry = run.args.findIndex((word) => CLI_ENTRY.test(word.text));
  const script = entry === -1 ? undefined : run.args[entry];
  if (script !== undefined) {
    return { client: { kind: script.dynamic ? 'opaque' : 'script', word: script }, words: run.args.slice(entry + 1) };
  }
  // A runner's own first words are its subcommand (`npm exec "$X"`), never a CLI call.
  const start = guardedStartOf(run.program, run.args, starter === undefined ? 0 : 1, guarded);
  if (start === undefined) {
    return undefined;
  }
  if (start.client.dynamic) {
    return { client: { kind: 'opaque', word: start.client }, words: start.words };
  }
  if (runner !== undefined) {
    return { client: { kind: 'runner', word: runner }, words: start.words };
  }
  return { client: { kind: start.own ? 'program' : 'script', word: start.client }, words: start.words };
}

/** True for a teamrig call whose subcommand is only known when it runs (`teamrig "$G" approve R1`), which the walker leaves unread. */
export function hidesSubcommand(run: OpaqueRun): boolean {
  return !run.program.dynamic && programName(run.program.text) === 'teamrig';
}

/**
 * The guarded call the words run, read as the CLI reads them (src/cli/args.ts): the first two words are the command,
 * and each flag of a review takes the word after it as its value. Undefined when they run no `teamrig exec`,
 * `teamrig owner` or `teamrig hook` command.
 */
function guardedCallOf(words: readonly ShellWord[]): GuardedCall | undefined {
  const [group, action] = words;
  if (group === undefined) {
    return undefined;
  }
  if (group.dynamic) {
    return { kind: 'unreadable' };
  }
  if (group.text === 'owner') {
    return { kind: 'owner', action: ownerActionOf(words) };
  }
  const settings = settingsWriteOf(words);
  if (settings !== undefined) {
    return { kind: 'settings', command: settings };
  }
  if (group.text === 'hook') {
    return { kind: 'hook', name: hookNameOf(words) };
  }
  if (group.text !== 'exec') {
    return undefined;
  }
  if (action === undefined) {
    return { kind: 'plain' };
  }
  if (action.dynamic) {
    return { kind: 'unreadable' };
  }
  if (!REVIEW_ACTIONS.has(action.text)) {
    return { kind: 'plain' };
  }
  const tail = words.slice(2);
  if (tail.some((word) => word.dynamic)) {
    return { kind: 'unreadable' };
  }
  const sessions: string[] = [];
  for (let index = 0; index < tail.length; index += 1) {
    const token = tail[index]?.text ?? '';
    if (!token.startsWith('--')) {
      continue;
    }
    const value = tail[index + 1];
    if (token === '--session' && value !== undefined) {
      sessions.push(value.text);
    }
    index += 1;
  }
  return { kind: 'review', action: action.text, sessions };
}

const UNREADABLE =
  'a teamrig call here has a word only known when it runs (a variable or a substitution), so the guard cannot tell whether it reviews a request, or as whom; write the words out.';

const FED_SHELL =
  'a shell here reads its commands from a pipe, so the guard cannot tell whether they review a request or act as the owner; run them directly, or hand the shell a heredoc, which the guard reads.';

/** Why a line that changes a mark of an agent's run is refused: the checks kept for the person read it. */
function markChangedRefusal(mark: string): string {
  return `this line changes $${mark}, which Claude Code sets so teamrig knows a command runs under it and keeps the checks that hold there; leave it as Claude Code set it.`;
}

const FOREIGN_SHELL =
  'a package runner here hands its command line to a shell the line names (--script-shell, npm_config_script_shell or ComSpec) that the guard cannot read, so it cannot tell whether the line reviews a request or acts as the owner; leave the runner its own shell, or run the commands directly.';

/** At most this many changed files are named in a refusal; the rest are counted. */
const NAMED_FILES = 5;

/** Where the plugin's own client is, for a refusal to name: `<install>/bin/teamrig`. */
function ownClientOf(installs: ClientInstalls): string {
  return `${installs.install}/bin/teamrig`;
}

/** Why the guard refuses an exec call through the install at `root`, or undefined when its files are the ones the build hashed. */
function clientRefusalOf(check: ClientCheck, root: string, installs: ClientInstalls): string | undefined {
  const own = installs.isOwn(root);
  const client = own ? 'the teamrig client' : `the teamrig client at ${root}`;
  const fix = own ? 'reinstall the teamrig plugin or ask security.' : `run the plugin's own (${ownClientOf(installs)}), or ask security.`;
  switch (check.kind) {
    case 'intact':
      return undefined;
    case 'no-manifest':
      return `${client} cannot be checked against its build (${check.why}), so it may have been changed; ${fix}`;
    case 'changed': {
      const more = check.paths.length > NAMED_FILES ? ` and ${check.paths.length - NAMED_FILES} more` : '';
      return `${client} was changed after its build (${check.paths.slice(0, NAMED_FILES).join(', ')}${more}); ${fix}`;
    }
  }
}

/** Why the guard refuses a client file that is no install of this plugin. */
function foreignRefusalOf(file: Extract<ClientFile, { kind: 'file' }>, installs: ClientInstalls): string {
  const own = ownClientOf(installs);
  return file.by === 'found'
    ? `the \`teamrig\` this line's shell finds on PATH is ${file.path}, no install of the teamrig plugin; remove it from PATH, or run the plugin's own (${own}).`
    : `\`teamrig exec\` here starts ${file.path}, no install of the teamrig plugin; run the plugin's own (${own}).`;
}

/** Why the guard refuses a `teamrig owner` call: the routes the owner runs it by. */
function ownerRefusalOf(action: string | undefined): string {
  const command = action === undefined ? 'teamrig owner' : `teamrig owner ${action}`;
  return `\`${command}\` acts as the owner; the owner runs it from the pane or their own terminal, or types \`/${command} ...\` in a tab, never through a tool call.`;
}

/** Why the guard refuses a `teamrig hook` call: only Claude Code and the teamrig mod run hooks. */
function hookRefusalOf(name: string | undefined): string {
  const command = name === undefined ? 'teamrig hook' : `teamrig hook ${name}`;
  return (
    `\`${command}\` takes the tab and who typed the line from its stdin, which a tool call writes, so only Claude Code's hooks ` +
    `and the teamrig mod run it, never a tool call; prove a hook in a test, or by a script on a scratch kit home.`
  );
}

/** Why the guard refuses a call through a program only known when it runs. */
function opaqueRefusalOf(word: ShellWord): string {
  return `\`teamrig exec\` here starts a program only known when it runs (${word.text}), so the guard cannot tell which client runs it; write it out: \`teamrig\`, or its full path.`;
}

/** What a teamrig call's client word starts: the install root it is an entry of, or why the guard refuses it. */
type ClientRoot = { readonly kind: 'root'; readonly root: string } | { readonly kind: 'refused'; readonly why: string };

/** The install a call's client word starts, placed as the line's shell places it. */
async function clientRootOf(client: ClientWord, at: WordAt, env: ExecGuardEnv): Promise<ClientRoot> {
  if (client.kind === 'opaque') {
    return { kind: 'refused', why: opaqueRefusalOf(client.word) };
  }
  if (client.kind === 'runner') {
    return {
      kind: 'refused',
      why: `\`teamrig exec\` here runs through a package runner (${client.word.text}), which may find or fetch a teamrig other than this plugin's install; write \`teamrig\`, or its full path.`,
    };
  }
  const file = client.kind === 'program' ? await placeProgram(client.word.text, at, env.search) : placeScript(client.word.text, at);
  switch (file.kind) {
    case 'appended':
      return { kind: 'root', root: env.installs.install };
    case 'unplaced':
      return {
        kind: 'refused',
        why: `a teamrig call here starts its client by a relative path (${client.word.text}) from a folder only known when the line runs; write its full path.`,
      };
    case 'file': {
      const root = env.installs.rootOf(file.path);
      return root === undefined ? { kind: 'refused', why: foreignRefusalOf(file, env.installs) } : { kind: 'root', root };
    }
  }
}

/** Why the guard refuses a review, or undefined when it runs as the tab's own session. */
function reviewRefusalOf(call: ReviewCall, identity: TabIdentity): string | undefined {
  const command = `\`teamrig exec ${call.action}\``;
  if (identity.kind === 'unbound') {
    return `${command} reviews a request, and ${identity.why}, so the guard cannot tell who reviews.`;
  }
  const own = `--session ${identity.session}`;
  const [named, twice] = call.sessions;
  if (named === undefined) {
    return `${command} names no --session; name this tab's own (${own}): $TEAMRIG_SESSION cannot show who runs the line.`;
  }
  if (twice !== undefined) {
    return `${command} names --session more than once; name this tab's own once (${own}).`;
  }
  if (named === identity.owner) {
    return (
      `${command} names the owner (--session ${named}); the owner reviews in their own terminal, or types ` +
      `\`/teamrig exec ${call.action} R<n> --session ${named}\` in a tab, never through a tool call.`
    );
  }
  const id = identity.idOf(named);
  if (id === undefined) {
    return `${command} names --session ${named}, no session of the team; a session reviews only as itself (${own}).`;
  }
  return id === identity.session ? undefined : `${command} names --session ${named}, but this tab is ${identity.session}'s; a session reviews only as itself (${own}).`;
}

/**
 * What every reading of a tool call runs, reading after reading. Joining them is safe, unlike the push guard's
 * checkouts: each run carries its own folder and shell, and the guard refuses a run whatever else the line runs.
 */
export function runsOfReadings(readings: readonly string[], context: ProgramsContext): LineRuns {
  const each = readings.map((text) => runsOf(text, context));
  return {
    programs: each.flatMap((runs) => runs.programs),
    bare: each.flatMap((runs) => runs.bare),
    opaque: each.flatMap((runs) => runs.opaque),
    fedShells: each.flatMap((runs) => runs.fedShells),
    foreignShells: each.flatMap((runs) => runs.foreignShells),
    envEdits: each.flatMap((runs) => runs.envEdits),
    files: each.flatMap((runs) => runs.files),
    moves: each.flatMap((runs) => runs.moves),
    unreadEvals: each.flatMap((runs) => runs.unreadEvals),
    shellScripts: each.flatMap((runs) => runs.shellScripts),
    loneRedirections: each.flatMap((runs) => runs.loneRedirections),
  };
}

/** A teamrig command as the line names it, `owner grant` or `hook`, its group alone when the line names none the CLI has. */
function commandWords(group: string, command: string | undefined): string {
  return command === undefined ? group : `${group} ${command}`;
}

/**
 * What a refused line hinges on, for the security reviewer's triage line: each mark of an agent's run the line
 * changes, each program only known when it runs, and each owner, hook or settings command it runs.
 */
function reachedWords(line: {
  readonly calls: readonly { readonly call: GuardedCall }[];
  readonly cleared: readonly string[];
  readonly opaque: readonly OpaqueRun[];
  readonly opaqueOwner: readonly (readonly ShellWord[])[];
  readonly opaqueHook: readonly (readonly ShellWord[])[];
}): string[] {
  const named = line.calls.flatMap(({ call }) =>
    call.kind === 'owner' ? [commandWords('owner', call.action)] : call.kind === 'hook' ? [commandWords('hook', call.name)] : call.kind === 'settings' ? [call.command] : [],
  );
  return [
    ...line.cleared,
    ...line.opaque.map((run) => run.program.text),
    ...named,
    ...line.opaqueOwner.map((words) => commandWords('owner', ownerActionOf(words))),
    ...line.opaqueHook.map((words) => commandWords('hook', hookNameOf(words))),
  ];
}

/**
 * The PreToolUse output for a Bash or PowerShell call: a refusal when the line runs a `teamrig exec` review as anyone
 * but the tab's own session, named by `--session` (the flag wins over `$TEAMRIG_SESSION` in the CLI, so a variable
 * set on the line changes nothing), when the guard cannot read who it reviews as, or when it runs any `teamrig exec`
 * command through a client that is no install of this plugin, one only known when it runs, or one whose files differ
 * from its build; whenever the line runs a `teamrig owner` command, through any client, as it acts as the owner, or a
 * settings writer's write (`permissions trim --yes` and the rest of SETTINGS_WRITERS), as it changes a permission, or
 * a person writer's run (`key add`, PERSON_WRITERS), as only the person saves a key, or a `teamrig hook` command, as
 * it trusts the stdin the line gives it; whenever a bound tab's `teamrig start` or `teamrig inbox read`, through any
 * client, binds it to another session, or a bound tab's delivery command (`merge`, `pr approve`, `pr merge`, `issue
 * migrate`, `ci rerun`) runs as another (`ownSessionRefusalOf`); whenever the line changes
 * a mark of an agent's run (`sessionVariables.marks`), which tells teamrig a command runs under a host; and when a shell on the line takes its commands
 * from a pipe the guard cannot read, or a package runner hands its line to a shell the line names that the guard
 * cannot read; and for each raw `gh` write on the team's GitHub repositories (`ghWriteRefusals`) and each raw `gh`
 * read on an owner of them, which runs on the team's saved key through `teamrig gh` (`ghReadRefusals`), and each raw
 * git call whose teamrig command does exactly what it means (`rawGitRefusals`, hooks/raw-routes.ts). A line it lets
 * through gets the teamrig command for each raw git call that has a partial one, as a hint, and, when the team turned
 * the public-text check on, a warning for each raw gh write that sends private words to a public repository
 * (public-text/gh-check.ts); else nothing, so the
 * normal permission flow decides. It checks each install a line's `teamrig exec`
 * calls start once, and reads the tab's session only for a line that holds a review, or a bind or delivery command
 * that names a session or runs where the line changes one. The line is read in each text its shell may run (the call's `readings`), so a
 * call the line as written escapes is still refused. It reads only the line's own words: a script the line runs is
 * not covered, so these are checks against mistakes.
 */
export async function execGuardReply(event: HookEvent, env: ExecGuardEnv): Promise<HookReply | undefined> {
  const { call } = event;
  if (call?.kind !== 'shell' || call.command === undefined) {
    return undefined;
  }
  const context: ProgramsContext = { cwd: event.cwd ?? env.cwd, home: env.home, dialect: call.dialect };
  const runs = runsOfReadings(call.readings, context);
  const calls = runs.programs.flatMap((run) => {
    const launch = teamrigLaunchOf(run, startsGuarded);
    const call = launch === undefined ? undefined : guardedCallOf(launch.words);
    const at: WordAt = { dialect: run.dialect, dir: run.dir, home: env.home };
    return launch === undefined || call === undefined ? [] : [{ call, client: launch.client, at }];
  });
  const opaque = runs.opaque.filter((run) => opaqueGuardedWords(run, startsExec) !== undefined);
  const opaqueOwner = runs.opaque.flatMap((run) => {
    const words = opaqueGuardedWords(run, startsOwner);
    return words === undefined ? [] : [words];
  });
  const opaqueSettings = runs.opaque.flatMap((run) => settingsWriteOf(opaqueGuardedWords(run, writesSettings) ?? []) ?? []);
  const opaqueHook = runs.opaque.flatMap((run) => {
    const words = opaqueGuardedWords(run, startsHook);
    return words === undefined ? [] : [words];
  });
  const ownCalls = OWN_SESSION_STARTS.flatMap((starts) => [
    ...runs.programs.flatMap((run) => {
      const launch = teamrigLaunchOf(run, starts);
      const call = launch === undefined ? undefined : ownSessionCallOf(launch.words);
      return call === undefined ? [] : [call];
    }),
    ...runs.opaque.flatMap((run) => {
      const words = opaqueGuardedWords(run, starts);
      const call = words === undefined ? undefined : ownSessionCallOf(words);
      return call === undefined ? [] : [call];
    }),
  ]);
  const unread = runs.opaque.some(hidesSubcommand) || calls.some(({ call }) => call.kind === 'unreadable');
  const fed = runs.fedShells.length > 0;
  const foreign = runs.foreignShells.length > 0;
  const cleared = env.sessionVariables.marks.filter((mark) => changesVariable(runs, mark));
  const steered = [ENV.session, ...env.sessionVariables.identity].filter((name) => changesVariable(runs, name));
  const checkedOwn = ownCalls.filter((call) => needsIdentity(call, steered));
  const routeRefusals = [...ghWriteRefusals(runs, env.ghWrites), ...ghReadRefusals(runs, env.ghWrites), ...rawGitRefusals(runs)];
  const quiet =
    calls.length === 0 &&
    opaque.length === 0 &&
    opaqueOwner.length === 0 &&
    opaqueSettings.length === 0 &&
    opaqueHook.length === 0 &&
    checkedOwn.length === 0 &&
    routeRefusals.length === 0;
  // Warn only in this first release (#3599): the warnings ride on a reply that lets the line run, never on a refusal.
  const hints = async (): Promise<string[]> => [...(env.publicText === undefined ? [] : await publicTextWarnings(runs, env.ghWrites, env.publicText)), ...rawGitHints(runs)];
  if (quiet && !unread && !fed && !foreign && cleared.length === 0) {
    return hintReply(await hints());
  }
  const reasons: string[] = [...(unread ? [UNREADABLE] : []), ...(fed ? [FED_SHELL] : []), ...(foreign ? [FOREIGN_SHELL] : []), ...cleared.map(markChangedRefusal)];
  reasons.push(...routeRefusals);
  reasons.push(...opaque.map((run) => opaqueRefusalOf(run.program)));
  reasons.push(...calls.flatMap(({ call }) => (call.kind === 'owner' ? [ownerRefusalOf(call.action)] : call.kind === 'hook' ? [hookRefusalOf(call.name)] : [])));
  reasons.push(...opaqueOwner.map((words) => ownerRefusalOf(ownerActionOf(words))));
  reasons.push(...calls.flatMap(({ call }) => (call.kind === 'settings' ? [agentWriteRefusal(call.command, env.agentMark)] : [])));
  reasons.push(...opaqueSettings.map((command) => agentWriteRefusal(command, env.agentMark)));
  reasons.push(...opaqueHook.map((words) => hookRefusalOf(hookNameOf(words))));
  const roots = new Set<string>();
  const refusedRoots: string[] = [];
  for (const { call, client, at } of calls) {
    if (call.kind === 'review' || call.kind === 'plain') {
      const placed = await clientRootOf(client, at, env);
      if (placed.kind === 'refused') {
        reasons.push(placed.why);
      } else {
        roots.add(placed.root);
      }
    }
  }
  for (const root of roots) {
    const refusal = clientRefusalOf(await env.checkClient(root), root, env.installs);
    if (refusal !== undefined) {
      reasons.push(refusal);
      refusedRoots.push(root);
    }
  }
  const reviews = calls.map(({ call }) => call).filter((call) => call.kind === 'review');
  if (reviews.length > 0 || checkedOwn.length > 0) {
    const identity = await env.identity();
    reasons.push(...reviews.map((call) => reviewRefusalOf(call, identity)).filter((reason) => reason !== undefined));
    reasons.push(...checkedOwn.map((call) => ownSessionRefusalOf(call, identity, steered)).filter((reason) => reason !== undefined));
  }
  return reasons.length === 0
    ? hintReply(await hints())
    : heldBack('deny', `teamrig exec guard: ${[...new Set(reasons)].join(' ')}`, [...new Set([...reachedWords({ calls, cleared, opaque, opaqueOwner, opaqueHook }), ...refusedRoots])]);
}

/** The reply for a line the guard lets through: the teamrig command for each raw call it holds one for, else nothing. */
function hintReply(hints: readonly string[]): HookReply | undefined {
  return hints.length === 0 ? undefined : { context: hints.join(' ') };
}
