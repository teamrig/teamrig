import { stringField, type JsonRecord } from '../../core/guards.ts';
import { ENV, KIT_NAME } from '../../core/home.ts';
import type { HostSteps } from '../../ports/host/index.ts';
import { planSlash, SESSION_FLAG, sessionReads, withSession, type CommandTable } from '../../slash/plan.ts';
import { joinWords, splitWords } from '../../slash/words.ts';
import { refuseUnlessPerson } from '../agent-run.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import type { CommandHelp } from '../help.ts';
import { hostNameOf, stepsOf } from '../host.ts';
import { openKit, rosterOf } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode, type ProcessExit } from '../runtime.ts';
import { readModRequest, sessionTeam, teamSessionOf, type HookOrigin } from './hook-input.ts';

/** What `hook slash-command` takes from the CLI: its command table, its help and its runner, given so this module never imports run.ts back. */
export interface SlashDeps {
  readonly table: CommandTable;
  readonly help: CommandHelp;
  /** Runs one command line, as `teamrig <argv>` in a terminal would. */
  readonly run: (argv: readonly string[], runtime: CliRuntime) => Promise<ProcessExit>;
}

/**
 * Where a line counts as the person's own, by Claude Code's prompt origin (`PromptOrigin.kind`): Enter at
 * the tab's prompt, or a message through Remote Control; or `band`, a press of a button in the mod's band
 * above the prompt (T6141), which only the person at the tab makes. Every other origin (another session, a
 * channel, a schedule, a plugin, `claude -p`) may run reads only.
 */
const PERSON_ORIGINS: ReadonlySet<string> = new Set(['composer', 'bridge', 'band']);

/** What the plugin's mod sends on stdin for one `/teamrig` line. */
interface SlashInput {
  /** The text typed after `/teamrig`. */
  readonly args: string;
  /** Claude Code's `PromptOrigin.kind` for the line; undefined when not given, which is not the person. */
  readonly origin: string | undefined;
  /** The line, exactly as `hook slash-command` printed it, that the person agreed to run. */
  readonly agreed: string | undefined;
}

function slashInputOf(fields: JsonRecord | undefined): SlashInput {
  if (fields === undefined) {
    return { args: '', origin: undefined, agreed: undefined };
  }
  return { args: stringField(fields, 'args') ?? '', origin: stringField(fields, 'origin'), agreed: stringField(fields, 'agreed') };
}

/**
 * The tab `/teamrig` was typed in: outside any team; in a team whose config does not load (the command
 * itself says why); or in a team, with its session there when it has one.
 */
type Tab =
  | { readonly kind: 'no-team' }
  | { readonly kind: 'no-config'; readonly team: string }
  | { readonly kind: 'team'; readonly team: string; readonly session: string | undefined };

/** The tab's team and session, read as its hooks read them (hook-input.ts): `$TEAMRIG_SESSION`, else the area it read its inbox as or was bound to. */
async function tabOf(origin: HookOrigin | undefined, runtime: CliRuntime): Promise<Tab> {
  const found = await sessionTeam(origin?.cwd, runtime);
  if (found.kind !== 'team') {
    return { kind: 'no-team' };
  }
  const kit = await openKit(runtime, found.team);
  if (kit.load.status !== 'loaded') {
    return { kind: 'no-config', team: found.team };
  }
  const roster = await rosterOf(runtime, kit, kit.load.config);
  return { kind: 'team', team: found.team, session: await teamSessionOf(runtime, kit, roster, origin?.session ?? null) };
}

/**
 * The runtime a typed command runs in: the tab's team pinned, so the command reads the team the tab's
 * session belongs to even after a `cd` into another team's project, and an empty stdin, which this
 * hook has already read.
 */
function tabRuntime(runtime: CliRuntime, tab: Tab): CliRuntime {
  const env = tab.kind === 'no-team' ? runtime.env : { ...runtime.env, [ENV.team]: tab.team };
  return { ...runtime, env, readStdin: () => Promise.resolve('') };
}

/** The lines `/teamrig` alone adds under the short help, in the host's own words: what runs as the tab's session, and what asks first. */
export function slashRule(table: CommandTable, steps: HostSteps, cli: string): string {
  return [
    `In a ${cli} tab, ${steps.pluginCommand(KIT_NAME)} <command> runs it there. Without --${SESSION_FLAG}, ${sessionReads(table).join(', ')}`,
    `run as this tab's session; a command that changes the team's files shows the line with this tab's session`,
    `and asks first. Those run only when you type them, never when another session, a channel or claude -p sends them.`,
  ].join('\n');
}

/** Why a write that did not come from the person is not run. */
function notThePerson(argv: readonly string[], origin: string | undefined): string {
  return `${KIT_NAME} ${joinWords(argv)} changes the team's files or acts on the machine, and /${KIT_NAME} runs that only when you type it in the tab; this line came from ${origin ?? 'an unnamed source'}. Run it in a terminal instead.`;
}

/**
 * `hook slash-command`: answers `/teamrig <args>` in a Claude Code tab. The teamrig plugin's mod
 * (src/mod/slash-hand.ts) runs it with `{"session_id", "cwd", "args", "origin", "agreed"}` on stdin,
 * `args` being the text typed after the command and `origin` Claude Code's `PromptOrigin.kind`. It splits
 * the text as a shell would and runs the line through the CLI's own runner, in the tab's team:
 * - a read runs at once: as typed, or, given no `--session`, as the tab's session, one line above the
 *   output saying so;
 * - a write runs only when the person typed it (REFUSED, exit 2, from any other origin): as typed when it
 *   names its `--session` or takes none; else it prints the line with the tab's session and exits 4, and
 *   runs that line once the mod sends it back as `agreed`;
 * - a command Claude Code or teamrig runs itself is refused with exit 64.
 * A tab that is no team session runs the line as typed, after one note.
 */
export function slashCommand(deps: SlashDeps): (args: ParsedArgs, runtime: CliRuntime) => Promise<ProcessExit> {
  return async (args, runtime) => {
    noPositionals(args);
    // Its stdin says who typed the line, and whoever runs it writes that stdin, so only the mod runs it (T3081). The
    // mod runs it without the host's mark of an agent's run; a tool call, a script and a hook have it.
    refuseUnlessPerson(
      runtime,
      `${KIT_NAME} hook slash-command`,
      (mark) =>
        `${KIT_NAME} hook slash-command answers /${KIT_NAME} typed in a tab and runs only from the ${KIT_NAME} mod; ${mark} is set, so ${hostNameOf(runtime)} started this run (a tool call, a script it runs or a hook). Type /${KIT_NAME} <command> in the tab instead.`,
    );
    const request = await readModRequest(runtime);
    const input = slashInputOf(request?.fields);
    const words = splitWords(input.args);
    if (!words.ok) {
      runtime.out.stderr(deps.help.usageError(words.problem, undefined));
      return EXIT.usage;
    }
    const plan = planSlash(words.words, deps.table);
    if (plan.kind === 'help') {
      runtime.out.stdout(`${deps.help.forCommand(undefined)}\n${slashRule(deps.table, stepsOf(runtime), hostNameOf(runtime))}`);
      return EXIT.ok;
    }
    if (plan.kind === 'internal') {
      runtime.out.stderr(deps.help.usageError(`${KIT_NAME} ${plan.command} is run by ${hostNameOf(runtime)} or by ${KIT_NAME} itself, never from /${KIT_NAME}`, plan.command));
      return EXIT.usage;
    }
    if (plan.effect === 'write' && (input.origin === undefined || !PERSON_ORIGINS.has(input.origin))) {
      throw new RefusedError(notThePerson(plan.argv, input.origin));
    }
    const tab = await tabOf(request?.event, runtime);
    const inTab = tabRuntime(runtime, tab);
    if (plan.kind === 'as-typed') {
      return deps.run(plan.argv, inTab);
    }
    const session = tab.kind === 'team' ? tab.session : undefined;
    if (session === undefined) {
      if (tab.kind === 'team') {
        runtime.out.stdout(`This tab is no team session yet, so it runs without --${SESSION_FLAG}; /${KIT_NAME} inbox read --${SESSION_FLAG} <you> binds it.`);
      }
      return deps.run(plan.argv, inTab);
    }
    const filled = withSession(plan, session, deps.table);
    if (plan.effect === 'write') {
      const line = `${KIT_NAME} ${joinWords(filled)}`;
      if (input.agreed !== line) {
        runtime.out.stdout(line);
        return EXIT.ask;
      }
    }
    runtime.out.stdout(`--${SESSION_FLAG} ${session} (this tab's session)`);
    return deps.run(filled, inTab);
  };
}
