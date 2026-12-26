import { errorMessage } from '../../core/guards.ts';
import { combinedReply } from '../../hooks/guard-set.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readHookInput } from './hook-input.ts';
import { writeReply } from '../hook-reply.ts';
import { membersNamed } from './hook-set-names.ts';
import { errorClassOf, withheldReplyOf } from './redact-failure.ts';

/**
 * `hook after <hook> ...` (T5821): the PostToolUse hooks a host runs on one tool call, in one process and one CLI load,
 * where each `hook <name>` once started its own process and loaded the whole CLI again. They read the same input, run
 * side by side, and answer as one reply, combined as the host combines separate hooks (hooks/guard-set.ts): the
 * replaced tool output from the first that gives one (only secret-redact does), the lines for the model joined in the
 * set's order, and a block from any (only secret-redact gives one, where the host takes the whole answer from the model
 * on a block instead of a replacement, T5569). A member that throws gives no answer and leaves one line on stderr
 * naming it, so the others still answer. The one exception is secret-redact (T7943): with no answer the host would show
 * the result unchecked, so a stand-in withholds it, and the stderr line names the error's class alone.
 */

/** The word after `hook` that names this set, as guard-runner.ts's GUARD_SET_HOOK names the guard set. */
export const AFTER_SET_HOOK = 'after';

/** One member's reply to the call, built as its own `hook <name>` builds it. */
export type AfterMember = (runtime: CliRuntime, event: HookEvent) => Promise<HookReply | undefined> | HookReply | undefined;

/** A member's module, loaded only when the set names it, as run.ts loads each `hook <name>` alone. */
export type AfterMemberLoad = () => Promise<AfterMember>;

/** The member that keeps secrets from the model, so the one whose failure may not pass for an answer. */
const SECRET_REDACT = 'secret-redact';

const loadSecretRedact: AfterMemberLoad = async () => (await import('./hook-secret-redact.ts')).secretRedactReplyOf;

/** The PostToolUse hooks an `after` set may name, each with the load of its reply. */
export const AFTER_MEMBERS: ReadonlyMap<string, AfterMemberLoad> = new Map<string, AfterMemberLoad>([
  [SECRET_REDACT, loadSecretRedact],
  ['loop-nudge', async () => (await import('./hook-loop-nudge.ts')).loopNudgeReplyOf],
  ['missing-cli', async () => (await import('./hook-missing-cli.ts')).missingCliReplyOf],
  ['failed-send', async () => (await import('./hook.ts')).failedSendReplyOf],
  ['route-reminder', async () => (await import('./hook.ts')).routeReminderReplyOf],
]);

/** The members whose failure is answered all the same, each with the reply that stands in for its own. */
const STAND_INS: ReadonlyMap<string, AfterMember> = new Map<string, AfterMember>([[SECRET_REDACT, withheldReplyOf]]);

/** A member as one run names it: its hook name, its load, and how the run's stderr line starts. */
interface NamedMember {
  readonly name: string;
  readonly load: AfterMemberLoad;
  readonly label: string;
}

/**
 * One member's reply; when its load or its reply throws, which it names on stderr, its stand-in's, or none. A member
 * with a stand-in has read what must not be shown, so its line leaves the error's message out.
 */
async function replyOrStandIn({ name, load, label }: NamedMember, runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  try {
    const member = await load();
    return await member(runtime, event);
  } catch (error) {
    const standIn = STAND_INS.get(name);
    const detail = standIn === undefined ? (errorMessage(error).split(/\r?\n/u, 1)[0] ?? '') : errorClassOf(error);
    runtime.out.stderr(`${label} gave no answer: ${detail}`);
    return standIn?.(runtime, event);
  }
}

/**
 * PostToolUse (and PostToolUseFailure) on the tools the named members watch: runs them on the one call and prints
 * their combined reply, to the event the call ended in. For input that is no hook payload it prints nothing.
 */
export function afterSetOf(members: ReadonlyMap<string, AfterMemberLoad>): (args: ParsedArgs, runtime: CliRuntime) => Promise<ExitCode> {
  return async (args, runtime) => {
    const named = membersNamed(args, members, 'hook');
    const { event } = await readHookInput(runtime);
    if (event === undefined) {
      return EXIT.ok;
    }
    const replies = await Promise.all(named.map(([name, load]) => replyOrStandIn({ name, load, label: `teamrig hook after: ${name}` }, runtime, event)));
    writeReply(runtime, event.name === 'tool-failed' ? 'tool-failed' : 'tool-end', combinedReply(replies));
    return EXIT.ok;
  };
}

/** `hook after` over the shipped members. */
export const hookAfter = afterSetOf(AFTER_MEMBERS);

/** `hook secret-redact`: the member on its own, for a host's line that names it alone, with the same stand-in (T7943). */
export function secretRedactOf(load: AfterMemberLoad): (args: ParsedArgs, runtime: CliRuntime) => Promise<ExitCode> {
  return async (args, runtime) => {
    noPositionals(args);
    const { event } = await readHookInput(runtime);
    const member: NamedMember = { name: SECRET_REDACT, load, label: `teamrig hook ${SECRET_REDACT}` };
    writeReply(runtime, 'tool-end', event === undefined ? undefined : await replyOrStandIn(member, runtime, event));
    return EXIT.ok;
  };
}

/** `hook secret-redact` over the shipped redactor. */
export const secretRedact = secretRedactOf(loadSecretRedact);
