import { ENV, KIT_NAME } from '../../core/home.ts';
import { writerLineOf, writerRefusal, type WriterCaller, type WriterLine } from '../../hooks/sandbox-writer.ts';
import { isCallId, resultsFolder, WriterResults, type WriterResult } from '../../hooks/writer-results.ts';
import { posixQuote, powershellQuote } from '../../open/quote.ts';
import type { HookEvent, HookReply, ShellCall } from '../../ports/host/index.ts';
import type { SandboxKind } from '../../ports/host/session-launcher.ts';
import { cmdShimPath, shShimPath } from '../../restore/cli-launcher.ts';
import { hooksOf } from '../host.ts';
import { rosterOf, type Kit } from '../kit.ts';
import type { CliRuntime, ProcessExit } from '../runtime.ts';
import type { GuardLoad } from './hook-guard-load.ts';
import { markedSessionOf, teamSessionOf } from './hook-input.ts';
import { restrictionOfEvent } from './hook-restriction.ts';

/**
 * The sandbox writer's hook (T6012 W1): a model in a sandboxed AI CLI cannot write the team's register, which lies
 * outside its sandbox. On a host that runs a rewritten call, this hook runs the model's one plain `teamrig` line itself,
 * as the session the hook proved, stores what it printed under the call's id, and rewrites the call to
 * `teamrig result <id>`, which only reads that store, so the sandbox runs a read. It runs in a set only after every
 * guard passed the call (hook-guard-set.ts `stage: 'after'`), and its throw refuses the call.
 */

/** What the hook takes from the CLI: its own run, given so this module never imports run.ts. */
export interface SandboxWriterDeps {
  readonly run: (argv: readonly string[], runtime: CliRuntime) => Promise<ProcessExit>;
}

/** The sandboxes whose shell cannot write outside the project, so the writer runs for them. */
const WRITER_SANDBOXES: ReadonlySet<SandboxKind> = new Set(['read-only', 'workspace-write']);

/** The command whose run would bind the tab to a session, which the writer never does for an unbound tab (C3). */
const BINDING_COMMAND = 'inbox read';

/** The call to answer: a shell line before it runs, on a host that runs a rewritten call. */
function writerCallOf(runtime: CliRuntime, event: HookEvent): ShellCall | undefined {
  const call = event.call;
  if (event.name !== 'tool-start' || call?.kind !== 'shell' || call.command === undefined) {
    return undefined;
  }
  return hooksOf(runtime).inputRewrite === true ? call : undefined;
}

/** The writer's one verdict over every text the shell may run: a take only when each reading takes the same words. */
function lineOfReadings(call: ShellCall, caller: WriterCaller, programs: readonly string[]): WriterLine {
  const readings = call.readings.length > 0 ? call.readings : [call.command ?? ''];
  const lines = readings.map((reading) => writerLineOf(reading, call.dialect, caller, programs));
  const refused = lines.find((line) => line.kind === 'refuse');
  if (refused !== undefined) {
    return refused;
  }
  const takes = lines.flatMap((line) => (line.kind === 'take' ? [line] : []));
  const [first] = takes;
  if (first === undefined) {
    return { kind: 'pass' };
  }
  const same = takes.length === lines.length && takes.every((take) => take.program === first.program && take.argv.join('\0') === first.argv.join('\0'));
  return same ? first : writerRefusal('the shell may read this line more than one way');
}

/** The spellings of the kit's program a line may run it by besides a bare `teamrig`: its shims, with either slash. */
function programsOf(kit: Kit): readonly string[] {
  const shims = [cmdShimPath(kit.paths.kitHome), shShimPath(kit.paths.kitHome)];
  return [...new Set(shims.flatMap((shim) => [shim, shim.replaceAll('\\', '/')]))];
}

/** The line that reads call `id`'s result, by the program the model ran, quoted for its shell. */
export function resultLine(dialect: ShellCall['dialect'], program: string, id: string, session: string): string {
  const tail = `result ${id} --session ${session}`;
  if (program === KIT_NAME) {
    return `${KIT_NAME} ${tail}`;
  }
  return dialect === 'powershell' ? `& ${powershellQuote(program)} ${tail}` : `${posixQuote(program)} ${tail}`;
}

/** Runs `argv` as `session`, its output kept rather than printed, for the store. */
async function runAs(runtime: CliRuntime, event: HookEvent, session: string, argv: readonly string[], deps: SandboxWriterDeps): Promise<Omit<WriterResult, 'at'>> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await deps.run(argv, {
    ...runtime,
    out: { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
    readStdin: async () => '',
    hostEvent: undefined,
    lockDeadline: undefined,
    cwd: event.cwd ?? runtime.cwd,
    env: { ...runtime.env, [ENV.session]: session },
  });
  return { stdout, stderr, code };
}

const refuse = (reason: string): HookReply => ({ verdict: { kind: 'deny', reason } });

/**
 * The writer's reply to a call: undefined where it does not run (no rewrite, no sandbox, no team session, no teamrig
 * line); a refusal for a teamrig line it will not take; else a rewrite to the stored result's read, after one run of
 * the line, which a repeat of the same call id reads back instead of running again.
 */
export async function sandboxWriterReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent, deps: SandboxWriterDeps): Promise<HookReply | undefined> {
  const call = writerCallOf(runtime, event);
  const { kit } = guard;
  if (call === undefined || kit === undefined || kit.load.status !== 'loaded') {
    return undefined;
  }
  const restriction = await restrictionOfEvent(runtime, event);
  if (restriction === undefined || !WRITER_SANDBOXES.has(restriction.sandbox)) {
    return undefined;
  }
  const roster = await rosterOf(runtime, kit, kit.load.config);
  const session = await teamSessionOf(runtime, kit, roster, event.session ?? null);
  if (session === undefined) {
    return undefined;
  }
  const name = roster.nameOf(session);
  const caller: WriterCaller = {
    team: kit.paths.team,
    sessions: [session, ...(name === undefined ? [] : [name]), ...roster.formerNamesOf(session), `${kit.paths.team}/${session}`],
    lead: kit.load.config.roles.lead === session,
  };
  const line = lineOfReadings(call, caller, programsOf(kit));
  if (line.kind === 'pass') {
    return undefined;
  }
  if (line.kind === 'refuse') {
    return refuse(line.reason);
  }
  if (line.command === BINDING_COMMAND && (await markedSessionOf(runtime, kit, roster, event.session ?? null)) !== session) {
    return refuse(writerRefusal(`${BINDING_COMMAND} would bind this tab to ${session}; run it outside the sandbox once`).reason);
  }
  if (call.id === undefined || !isCallId(call.id)) {
    return refuse(writerRefusal('the host gave this call no id to keep its result under').reason);
  }
  const results = new WriterResults(runtime.files, runtime.clock, resultsFolder(kit.paths.state, session));
  if ((await results.read(call.id)) === undefined) {
    await results.write(call.id, await runAs(runtime, event, session, line.argv, deps));
  }
  return {
    verdict: {
      kind: 'rewrite',
      input: { ...call.input, command: resultLine(call.dialect, line.program, call.id, session) },
      reason: `${KIT_NAME} sandbox writer ran ${line.command} as ${session} outside the sandbox; this call reads its result`,
    },
  };
}
