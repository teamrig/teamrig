import { resolveKitHome } from '../core/home.ts';
import { callRefusalOf, type CallRefusal } from '../hooks/call-refusal.ts';
import { carryFolder, hasCarried, HeldText, HookCarry, joinCarried, PromptCarry, type CarriedText } from '../hooks/hook-carry.ts';
import type { HookEventName } from '../ports/host/index.ts';
import type { ParsedArgs } from './args.ts';
import { GUARD_HOOKS, GUARD_SET_HOOK } from './guard-runner.ts';
import { hooksIfRun, hostIdOf } from './host.ts';
import { writeReply } from './hook-reply.ts';
import { EXIT, type CliRuntime, type ProcessExit } from './runtime.ts';

/** The words a hook command's name starts with in the command table (`hook push-guard`). */
const HOOK_PREFIX = 'hook ';

/** A CLI command as the table loads it. */
export type CommandRun = (args: ParsedArgs, runtime: CliRuntime) => Promise<ProcessExit>;

/** What tells the security reviewer of a hook's refusal, given the payload the hook read; it never writes stdout. */
export type RefusalReporter = (runtime: CliRuntime, input: string, refusal: CallRefusal) => Promise<void>;

/**
 * The longest a refusal's report may add to a hook's run. The AI CLI takes a hook's answer when its process ends, and
 * a refusing hook past its timeout (in Claude Code's hooks.json) is, on Claude Code, a non-blocking error, so the
 * refused call would run: past this the report is dropped and the hook returns, well inside that timeout on a slow host
 * too.
 */
export const REPORT_DEADLINE_MS = 2_500;

/** `work`, settled or dropped at `ms`, whichever comes first; it never rejects. */
async function withinDeadline(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([work.catch(() => undefined), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Loaded only once a hook refused, so a hook that passes, as nearly every call does, never loads the team's inbox code. */
async function reportByTeam(runtime: CliRuntime, input: string, refusal: CallRefusal): Promise<void> {
  const { reportRefusal } = await import('./hook-refusal-report.ts');
  await reportRefusal(runtime, input, refusal);
}

/** `work`'s result, or undefined when it fails: a lost carried hint never breaks a hook (T5583). */
async function quietly<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch {
    return undefined;
  }
}

/**
 * The events whose text a run holds while it lasts (T8047). Not a guard's, whose cut run the AI CLI answers for by its
 * own rule, nor a helper's or an ending session's, which the session's next prompt has no use for.
 */
const HELD_EVENTS: ReadonlySet<HookEventName | 'other'> = new Set<HookEventName>(['session-start', 'prompt', 'tool-end', 'tool-failed', 'stop']);

/** The carry of one hook run: its session's store and the event the run answers. */
interface RunCarry {
  readonly store: HookCarry;
  readonly session: string;
  readonly on: HookEventName | 'other';
  /** Whether a tool-end reply's text is kept for the next prompt: the host's own has no room for it (T5583). */
  readonly keepsToolEnd: boolean;
  /** The run's text, held while it lasts; undefined for an event or a helper whose text is not held. */
  readonly held: HeldText | undefined;
}

/** Whether `command` runs a guard or a set of them. */
function isGuardCommand(command: string): boolean {
  const name = isHookCommand(command) ? command.slice(HOOK_PREFIX.length) : '';
  return name === GUARD_SET_HOOK || GUARD_HOOKS.has(name);
}

/**
 * The carry of a hook run, read from the hook's input; undefined when the input names no session, or when the run has
 * neither text to hold nor, on a host whose tool-end reply has no room for text (`toolEndText: 'next-prompt'`), a
 * reply to keep. A guard answers only before a tool call, so it has neither: its input is left unread here, as the
 * input gate (hook-input-gate.ts) must judge it before anything parses it.
 */
async function runCarryOf(command: string, runtime: CliRuntime, readStdin: () => Promise<string>): Promise<RunCarry | undefined> {
  const bridge = isGuardCommand(command) ? undefined : hooksIfRun(runtime);
  if (bridge === undefined) {
    return undefined;
  }
  const text = await quietly(readStdin);
  const event = text === undefined ? undefined : bridge.parse(text, runtime.hostEvent);
  if (event?.session === undefined) {
    return undefined;
  }
  const { name: on, session } = event;
  const keepsToolEnd = bridge.toolEndText === 'next-prompt';
  const holds = HELD_EVENTS.has(on) && event.helper?.id === undefined;
  if (!keepsToolEnd && !holds) {
    return undefined;
  }
  const folder = carryFolder(resolveKitHome(runtime.env, runtime.userHome), hostIdOf(runtime));
  const store = new HookCarry(runtime.files, folder, () => runtime.newId(), runtime.clock);
  return { store, session, on, keepsToolEnd, held: holds ? new HeldText(store, session, { pid: runtime.pid, id: runtime.newId() }) : undefined };
}

/** What waits for the session's prompt: text kept for it, then what its cut runs held, which this run holds at once. */
async function takenFor(carry: RunCarry, runtime: CliRuntime): Promise<CarriedText | undefined> {
  const kept = await quietly(() => carry.store.take(carry.session));
  const cut = await quietly(() => carry.store.takeCut(carry.session, (pid) => runtime.sessionProcesses.alive(pid)));
  const taken = joinCarried(kept, cut);
  if (!hasCarried(taken)) {
    return undefined;
  }
  await carry.held?.took(taken);
  return taken;
}

/**
 * After a prompt hook: text taken for its reply that no reply gave goes out alone when the hook passed with nothing to
 * say, else back to the store for the next prompt.
 */
async function settlePrompt(carry: RunCarry, taken: PromptCarry, given: CliRuntime, code: ProcessExit | undefined): Promise<void> {
  if (taken.state === 'open' && code === EXIT.ok) {
    writeReply(given, 'prompt', undefined);
  }
  if (taken.state !== 'given') {
    await quietly(() => carry.store.keep(carry.session, taken.carried));
  }
}

/** Whether a command is one of the hooks an AI CLI runs (`hook <name>`). */
export function isHookCommand(command: string): boolean {
  return command.startsWith(HOOK_PREFIX);
}

/**
 * Runs a hook command and, once it replied with a refusal of a tool call (callRefusalOf), reports the first one
 * through `report`. The hook's replies reach this through `runtime.replied` (writeReply, hook-reply.ts), in the
 * core's terms, so no host's output format is read; the listener given replaces any outer one, so a hook run inside
 * another is reported once. The hook reads its stdin through a copy kept for the report. A report that fails, throws
 * or outlasts `deadlineMs` is dropped: the hook's answer and exit code stand either way.
 *
 * On a host whose tool-end reply has no room for text (`toolEndText: 'next-prompt'`, T5583), a tool-end or
 * tool-failed reply's context and notice are kept for the session, and a prompt hook's reply gives them first, once
 * (`runtime.carried`, hook-reply.ts). A run inside another prompt run leaves the take to the outer one.
 *
 * On every host, the text of a run of HELD_EVENTS is held on disk until the run ends (T8047): what its steps give
 * `runtime.hold`, then its reply's. An AI CLI drops what a hook it cuts printed, so the session's next prompt gives it.
 */
export async function runHook(
  command: CommandRun,
  args: ParsedArgs,
  runtime: CliRuntime,
  report: RefusalReporter = reportByTeam,
  deadlineMs: number = REPORT_DEADLINE_MS,
): Promise<ProcessExit> {
  let input: Promise<string> | undefined;
  const readStdin = (): Promise<string> => (input ??= runtime.readStdin());
  const carry = await runCarryOf(args.command, runtime, readStdin);
  const takes = carry?.on === 'prompt' && runtime.carried === undefined;
  const taken = takes ? await takenFor(carry, runtime) : undefined;
  if (takes) {
    await quietly(() => carry.store.sweep());
  }
  const ownCarry = taken === undefined ? undefined : new PromptCarry(taken);
  const carried = ownCarry ?? runtime.carried;
  let refusal: CallRefusal | undefined;
  let toolEnd: CarriedText | undefined;
  const replied: NonNullable<CliRuntime['replied']> = (on, reply) => {
    refusal ??= callRefusalOf(on, reply);
    carry?.held?.replied(on, reply);
    if (carry?.keepsToolEnd === true && (on === 'tool-end' || on === 'tool-failed')) {
      toolEnd = joinCarried(toolEnd, { context: reply.context, notice: reply.notice });
    }
  };
  const hold = async (text: CarriedText): Promise<void> => carry?.held?.add(text);
  const given: CliRuntime = { ...runtime, readStdin, replied, carried, hold };
  let code: ProcessExit | undefined;
  try {
    code = await command(args, given);
  } finally {
    if (carry !== undefined && ownCarry !== undefined) {
      await settlePrompt(carry, ownCarry, given, code);
    }
    const kept = toolEnd;
    if (carry !== undefined && hasCarried(kept)) {
      await quietly(() => carry.store.keep(carry.session, kept));
    }
    // Last: a run cut before this shows a text twice at worst, and never loses it.
    await quietly(async () => carry?.held?.end());
  }
  const found = refusal;
  if (found !== undefined) {
    await withinDeadline(
      readStdin().then((text) => report(runtime, text, found)),
      deadlineMs,
    );
  }
  return code;
}
