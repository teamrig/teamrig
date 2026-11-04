import type { HookAsk } from '../serve/hook-client.ts';
import type { NodeEntry } from './node-main.ts';

/**
 * The fail-closed runner around teamrig's guard hooks (T1818). Claude Code lets a tool call through when a PreToolUse
 * command hook exits with anything but 0 or 2, or outlives its timeout, so a guard that cannot load, throws, hangs or
 * prints something other than its answer stops guarding with no sign. The runner turns each of those into exit 2,
 * which blocks the call and shows the model a line naming the guard, what went wrong and the fix. For a host that is
 * given its blocks as a printed reply (`HookBridge.blocksByReply`), it writes that reply and ends 0.
 *
 * It imports nothing at run time (the imports above are types), so the code that can break under it is the CLI it loads.
 * A running `teamrig serve` answers first when it can (T7567); its answer is judged as the CLI's, and any failure to
 * get one runs the CLI here as before.
 * The time limit fires only while this thread is free: guard-main.ts runs the CLI on a worker thread (guard-thread.ts,
 * T2433), so a guard stuck in synchronous work is blocked at the limit too. Not caught: the process running out of
 * memory, a broken runner or entry script, and a missing Node.js.
 */

/**
 * How long a guard may run before the runner blocks the call, on a hook line that names no limit of its own
 * (ANSWER_LIMIT_FLAG). Under the 15 s timeout such lines stand beside, so the runner answers before the host's timeout,
 * which would let the call through; the margin covers Node.js starting.
 */
export const GUARD_LIMIT_MS = 12_000;

/**
 * The CLI run the runner loads and judges: `runWithNode` in `node-main.ts`, run on the guard thread. Its exit code is
 * a plain number, since it comes back across the thread and the runner judges any code.
 */
export type GuardMain = (argv: readonly string[], entry: NodeEntry) => Promise<number>;

/** What a guard run ended with. */
export type GuardOutcome =
  | { readonly kind: 'answered'; readonly code: number; readonly stdout: readonly string[] }
  | { readonly kind: 'load-failed'; readonly cause: unknown }
  | { readonly kind: 'crashed'; readonly cause: unknown }
  | { readonly kind: 'timed-out'; readonly limitMs: number }
  | { readonly kind: 'not-a-hook'; readonly argv: readonly string[] };

/** What the runner tells Claude Code. */
export interface GuardVerdict {
  /** 0 passes the guard's answer on; 2 blocks the tool call. */
  readonly exitCode: 0 | 2;
  /** The answer Claude Code reads on exit 0: nothing, or the guard's one JSON object. */
  readonly stdout: string;
  /** Why the call is blocked, which Claude Code shows the model on exit 2; empty when the answer passes on. */
  readonly stderr: string;
}

/** What the runner takes from the process; `guard-main.ts` gives it the real one. */
export interface GuardHost {
  /** Calls `listener` on an uncaught exception or an unhandled rejection. */
  onFatal(listener: (cause: unknown) => void): void;
  /** Calls `fire` after `ms`, holding the process open until then; `release` stops the holding, not the call. */
  startLimit(ms: number, fire: () => void): { readonly release: () => void };
  /** Milliseconds on a clock that only goes forward, to count a later limit from the run's start. */
  now(): number;
  write(text: string): void;
  writeError(text: string): void;
  /** The reply that blocks `event` on the host `argv` names, saying `reason`; undefined where exit 2 is the block. */
  blockReply(argv: readonly string[], event: string, reason: string): string | undefined;
  /** Ends the process now. */
  exit(code: number): void;
  /** The code the process ends with once its work drains. */
  setExitCode(code: number): void;
  /** The hook's input, the process's whole stdin. */
  readStdin(): Promise<string>;
  /** Asks the running `teamrig serve` to run the hook line (T7567); a fallback, or a throw, runs it in-process. */
  askServe(argv: readonly string[], stdin: string): Promise<HookAsk>;
}

/** What a thrown value says, on one line. */
function causeText(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text.split(/\r?\n/, 1)[0] ?? '';
}

/** Whether `text` is one JSON object, the only answer a guard prints besides nothing. */
function isJsonObject(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

const UPDATE_FIX = 'update the teamrig plugin and restart the session; if that does not clear it, tell your lead.';
const SLOW_FIX = 'retry the call; if every call times out, the host is overloaded or the guard hangs: tell your lead.';
/** The most of a wrong answer the block line quotes. */
const QUOTE_CHARS = 200;

function blocked(subject: string, what: string, fix: string): GuardVerdict {
  return {
    exitCode: 2,
    stdout: '',
    stderr: `teamrig blocked this call: its ${subject} ${what}, and a guard that cannot answer must not let a call through. Fix: ${fix}\n`,
  };
}

/** The verdict on a guard run: its answer passed on, or the call blocked. `subject` names what ran, as `guardSubject` words it. */
export function judgeGuard(subject: string, outcome: GuardOutcome): GuardVerdict {
  switch (outcome.kind) {
    case 'load-failed':
      return blocked(subject, `could not load (${causeText(outcome.cause)})`, UPDATE_FIX);
    case 'crashed':
      return blocked(subject, `crashed (${causeText(outcome.cause)})`, UPDATE_FIX);
    case 'timed-out':
      return blocked(subject, `gave no answer within ${outcome.limitMs / 1000} s`, SLOW_FIX);
    case 'not-a-hook':
      return {
        exitCode: 2,
        stdout: '',
        stderr: `teamrig blocked this run: the guard entry runs only \`hook <name>\` or \`hook guards <name> ...\`, never ${JSON.stringify(outcome.argv.join(' ').slice(0, QUOTE_CHARS))}; run other commands through \`teamrig\`.\n`,
      };
    case 'answered':
      break;
  }
  const text = outcome.stdout.join('\n');
  if (outcome.code === 2) {
    // The guard's own block: Claude Code shows stderr then, not stdout, so what it printed moves there.
    return { exitCode: 2, stdout: '', stderr: text.trim() === '' ? '' : `${text}\n` };
  }
  if (outcome.code !== 0) {
    return blocked(subject, `ended with exit ${outcome.code}`, UPDATE_FIX);
  }
  if (text.trim() === '') {
    return { exitCode: 0, stdout: '', stderr: '' };
  }
  if (!isJsonObject(text)) {
    return blocked(subject, `printed something other than its JSON answer (${JSON.stringify(text.slice(0, QUOTE_CHARS))})`, UPDATE_FIX);
  }
  return { exitCode: 0, stdout: `${text}\n`, stderr: '' };
}

/**
 * The hooks hooks.json runs through the guard entry one by one, and so the only names `hook <name>` takes there
 * (guard-hooks.test.ts holds them to hooks.json and to an earlier setup's Codex lines): any other hook would run through
 * an entry no guard expects it in (T3069). The set's guards stay here too: a Codex CLI hooks file an earlier setup wrote
 * still runs each alone until the next setup rewrites it, and a guard the runner refused would block every call.
 */
export const GUARD_HOOKS: ReadonlySet<string> = new Set([
  'push-guard',
  'package-guard',
  'secret-guard',
  'db-write-guard',
  'exec-guard',
  'queue-guard',
  'pass-record-guard',
  'install-guard',
  'service-role-guard',
  'cold-send',
  'helper-gate',
  'picker-guard',
]);

/** The hook that runs several guards on one call in one CLI load (T5553): `hook guards <name> ...`. */
export const GUARD_SET_HOOK = 'guards';

/**
 * The hooks `hook guards` may name (hook-guard-set.ts `setMembersOf`, not imported: see above; its spec holds the two
 * equal): the guards, and the PreToolUse hooks that run beside them on a shell call (T5821).
 */
export const SET_GUARDS: ReadonlySet<string> = new Set([
  'push-guard',
  'package-guard',
  'secret-guard',
  'db-write-guard',
  'exec-guard',
  'queue-guard',
  'pass-record-guard',
  'install-guard',
  'service-role-guard',
  'picker-guard',
  'readonly-allow',
  'route-allow',
  'sandbox-writer',
]);

/** The flag naming the host a hook line runs in (args.ts `HOST_FLAG`, not imported: see above). */
const HOST_FLAG = '--host';
/** A host's adapter id as hooks lines write it: lowercase words joined by hyphens, such as `claude-code`. */
const HOST_ID_WORD = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
/** The flag a host whose hook input names no event writes after the hook (args.ts `HOST_EVENT_FLAG`, not imported: see above). */
const HOST_EVENT_FLAG = '--host-event';
/** A host's hook event name as its hooks file writes it: letters only, such as `PreToolUse`. */
const HOST_EVENT_WORD = /^[A-Za-z]+$/u;

/**
 * The flag that says how many seconds the runner may take on this line (T7817). The line carries it because the host's
 * own timeout stands beside it in the same file: a line an earlier setup wrote has neither, and keeps GUARD_LIMIT_MS
 * under its old timeout. Only the runner reads it; the service and the CLI never see it.
 */
export const ANSWER_LIMIT_FLAG = '--answer-within';
/** Whole seconds from 1 to 999: never 0, a sign or a fraction. */
const ANSWER_LIMIT_WORD = /^[1-9][0-9]{0,2}$/u;

/** The event every guard hook runs on, for a line that names none since its host's input does. */
const GUARD_EVENT = 'PreToolUse';

/** The flags a hook line may carry after the guard's name, each with the shape its value must have. */
const HOOK_FLAGS: ReadonlyMap<string, RegExp> = new Map([
  [HOST_FLAG, HOST_ID_WORD],
  [HOST_EVENT_FLAG, HOST_EVENT_WORD],
  [ANSWER_LIMIT_FLAG, ANSWER_LIMIT_WORD],
]);

/**
 * The guards a guard hook line names, in its order, and the words after them; undefined when it names none the entry
 * runs: `hook <name>` for one, `hook guards <name> ...` for a set, at least one and each once.
 */
function guardsOf(argv: readonly string[]): { readonly guards: readonly string[]; readonly flags: readonly string[] } | undefined {
  const [group, name, ...after] = argv;
  if (group !== 'hook' || name === undefined) {
    return undefined;
  }
  if (name !== GUARD_SET_HOOK) {
    return GUARD_HOOKS.has(name) ? { guards: [name], flags: after } : undefined;
  }
  const end = after.findIndex((word) => word.startsWith('--'));
  const guards = end === -1 ? after : after.slice(0, end);
  const named = guards.length > 0 && new Set(guards).size === guards.length && guards.every((guard) => SET_GUARDS.has(guard));
  return named ? { guards, flags: after.slice(guards.length) } : undefined;
}

/** Whether `flags` are at most the HOOK_FLAGS, each once, with a value of its shape and in any order. */
function hookFlagsOk(flags: readonly string[]): boolean {
  if (flags.length % 2 !== 0) {
    return false;
  }
  const seen = new Set<string>();
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index] ?? '';
    const shape = HOOK_FLAGS.get(flag);
    const value = flags[index + 1] ?? '';
    if (shape === undefined || seen.has(flag) || !shape.test(value)) {
      return false;
    }
    seen.add(flag);
  }
  return true;
}

/**
 * Whether `argv` is `hook <name>` for a guard hook, or `hook guards <name> ...` for a set of them, with at most
 * `--host <id>`, `--host-event <event>` and `--answer-within <seconds>` after it, each once and in any order, and
 * nothing else. The guard entry loads the whole CLI, so any other words would run a CLI command no guard reads as one
 * (`node <plugin>/dist/cli/guard-main.js roles grant ...`, T3069).
 */
export function isHookArgv(argv: readonly string[]): boolean {
  const named = guardsOf(argv);
  return named !== undefined && hookFlagsOk(named.flags);
}

/** How long the runner may take on the hook line `argv`: what its `--answer-within` says, else GUARD_LIMIT_MS. */
export function guardLimitMs(argv: readonly string[]): number {
  const at = argv.indexOf(ANSWER_LIMIT_FLAG);
  const seconds = at === -1 ? '' : (argv[at + 1] ?? '');
  return ANSWER_LIMIT_WORD.test(seconds) ? Number(seconds) * 1_000 : GUARD_LIMIT_MS;
}

/** The hook line `argv` without the runner's own `--answer-within <seconds>`, as the service and the CLI read it. */
export function withoutAnswerLimit(argv: readonly string[]): readonly string[] {
  const at = argv.indexOf(ANSWER_LIMIT_FLAG);
  return at === -1 ? argv : [...argv.slice(0, at), ...argv.slice(at + 2)];
}

/** What a block line calls the guard hook `argv` runs: `push-guard guard` for one, `guards a, b and c` for a set. */
export function guardSubject(argv: readonly string[]): string {
  const guards = guardsOf(argv)?.guards ?? [];
  if (argv[1] !== GUARD_SET_HOOK) {
    return `${guards[0] ?? argv[1] ?? 'hook'} guard`;
  }
  const last = guards.at(-1) ?? '';
  return guards.length <= 1 ? `guards ${last}` : `guards ${guards.slice(0, -1).join(', ')} and ${last}`;
}

/**
 * The service's answer to the hook line, or undefined when the guard runs in-process: the service could not answer
 * (a fallback), or reading stdin or asking threw. A throw is never a verdict, since the in-process run judges it anew.
 */
async function askedServe(argv: readonly string[], readStdin: () => Promise<string>, host: GuardHost): Promise<Extract<HookAsk, { kind: 'answered' }> | undefined> {
  try {
    const asked = await host.askServe(argv, await readStdin());
    return asked.kind === 'answered' ? asked : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes the verdict and gives the exit that tells it. A block goes out as the host's own reply, exit 0, where it is
 * given one; with none, or when that reply cannot be written, it is exit 2. Its reason goes to stderr either way.
 */
function tell(argv: readonly string[], verdict: GuardVerdict, host: GuardHost): 0 | 2 {
  if (verdict.stdout !== '') {
    host.write(verdict.stdout);
  }
  if (verdict.stderr !== '') {
    host.writeError(verdict.stderr);
  }
  if (verdict.exitCode === 0) {
    return 0;
  }
  const at = argv.indexOf(HOST_EVENT_FLAG);
  const event = at === -1 ? GUARD_EVENT : (argv[at + 1] ?? GUARD_EVENT);
  const reply = host.blockReply(argv, event, verdict.stderr.trim() === '' ? 'teamrig blocked this call' : verdict.stderr.trim());
  if (reply === undefined) {
    return 2;
  }
  try {
    host.write(`${reply}\n`);
    return 0;
  } catch {
    return 2;
  }
}

/**
 * Runs the guard `hook <name>`, or the set `hook guards <name> ...`, that `argv` names, and blocks any other argv before
 * it loads anything: loads the CLI with `load` once, runs it with its stdout kept back, and
 * tells Claude Code the verdict. The first outcome decides; once the answer is out, the process may finish its work
 * until the limit, then ends with the verdict's code, so Claude Code's timeout never drops a given answer. The limit is
 * the line's own (`guardLimitMs`); the team config the guard reads may shorten the wait for the answer, never lengthen it.
 */
export async function runGuard(argv: readonly string[], script: string, load: () => Promise<GuardMain>, host: GuardHost, limitMs = guardLimitMs(argv)): Promise<void> {
  if (!isHookArgv(argv)) {
    host.exit(tell(argv, judgeGuard('entry', { kind: 'not-a-hook', argv }), host));
    return;
  }
  const subject = guardSubject(argv);
  const hookLine = withoutAnswerLimit(argv);
  let told: 0 | 2 | undefined;
  // A write that throws leaves `told` unset, so the crash it causes is judged and told in its place.
  const settle = (outcome: GuardOutcome): 0 | 2 => (told ??= tell(argv, judgeGuard(subject, outcome), host));
  const end = (outcome: GuardOutcome): void => host.exit(settle(outcome));
  host.onFatal((cause) => end({ kind: 'crashed', cause }));
  const startedAt = host.now();
  const limits = [host.startLimit(limitMs, () => end({ kind: 'timed-out', limitMs }))];
  const releaseLimits = (): void => limits.forEach((limit) => limit.release());
  let shortestMs = limitMs;
  // `guards.answerSeconds` of the team config (T7817), known only once the guard has read it. It is a timer beside the
  // line's own, which stays as the ceiling, and it counts from the run's start: the time the config took to read is
  // time the call waited. It bounds only the wait for an answer, so the work after one keeps the line's whole limit.
  const shorten = (ms: number): void => {
    if (told !== undefined || ms >= shortestMs) {
      return;
    }
    shortestMs = ms;
    const fire = (): void => {
      if (told === undefined) {
        end({ kind: 'timed-out', limitMs: ms });
      }
    };
    limits.push(host.startLimit(Math.max(0, ms - (host.now() - startedAt)), fire));
  };

  // stdin is read once: the service's ask and an in-process run after its fallback share the one read.
  let stdinRead: Promise<string> | undefined;
  const readStdin = (): Promise<string> => (stdinRead ??= host.readStdin());
  const served = await askedServe(hookLine, readStdin, host);
  if (served !== undefined) {
    if (served.stderr !== '') {
      host.writeError(served.stderr);
    }
    // The service's answer is judged as an in-process one, so a wrong answer still blocks the call.
    host.setExitCode(settle({ kind: 'answered', code: served.exitCode, stdout: served.stdout === '' ? [] : [served.stdout.replace(/\n$/u, '')] }));
    releaseLimits();
    return;
  }

  let main: GuardMain;
  try {
    main = await load();
  } catch (cause) {
    end({ kind: 'load-failed', cause });
    return;
  }
  const stdout: string[] = [];
  const entry: NodeEntry = { out: { stdout: (line) => stdout.push(line), stderr: (line) => host.writeError(`${line}\n`) }, script, readStdin, guardLimit: shorten };
  try {
    const code = await main(hookLine, entry);
    host.setExitCode(settle({ kind: 'answered', code, stdout }));
    releaseLimits();
  } catch (cause) {
    end({ kind: 'crashed', cause });
  }
}
