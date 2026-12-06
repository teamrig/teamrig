import { errorMessage } from '../../core/guards.ts';
import { combinedGuardReply, type GuardAnswer } from '../../hooks/guard-set.ts';
import { refusalOf, type HookEvent, type HookReply } from '../../ports/host/index.ts';
import type { ParsedArgs } from '../args.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { guardLoadOf, type GuardLoad } from './hook-guard-load.ts';
import { membersNamed } from './hook-set-names.ts';
import { readHookInput } from './hook-input.ts';
import { writeReply } from '../hook-reply.ts';
import type { RouteAllowDeps } from './hook-route-allow.ts';
import type { SandboxWriterDeps } from './hook-sandbox-writer.ts';

/**
 * Each member's module, loaded only when a set names that member (T6351): a hook process loads the graph of the
 * members its set runs, so a Read call's secret guard never loads the push guard's git or the route table's commands.
 */
const pushGuard = () => import('./hook-push-guard.ts');
const packageGuard = () => import('./hook-package-guard.ts');
const secretGuard = () => import('./hook-secret-guard.ts');
const dbWriteGuard = () => import('./hook-db-write-guard.ts');
const execGuard = () => import('./hook-exec-guard.ts');
const passRecordGuard = () => import('./hook-pass-record-guard.ts');
const installGuard = () => import('./hook-install-guard.ts');
const serviceRoleGuard = () => import('./hook-service-role-guard.ts');
const pickerGuard = () => import('./hook-picker-guard.ts');
const readonlyAllow = () => import('./hook-readonly-allow.ts');
const routeAllow = () => import('./hook-route-allow.ts');
const sandboxWriter = () => import('./hook-sandbox-writer.ts');

/**
 * `hook guards <name> ...` (T5553, T5821): the PreToolUse hooks a host runs on one tool call, in one process and one CLI
 * load, where each `hook <name>` once started its own process and loaded the whole CLI again. They read the same input
 * and the same config load, run side by side, and answer as one reply, combined as the host combines separate hooks
 * (hooks/guard-set.ts), so any refusal beats any allow. A guard that throws refuses the call, naming it; a member that
 * only ever allows, or that prints nothing on an error when it runs alone, gives no answer when it throws, as alone.
 */

/** One member's reply to the call, built as its own `hook <name>` builds it. */
type MemberReplyOf = (runtime: CliRuntime, guard: GuardLoad, event: HookEvent) => Promise<HookReply | undefined> | HookReply | undefined;

/**
 * What a member's throw means: `refuse` for a guard, which must not let a call through when it cannot answer; `pass`
 * for a member whose own hook prints nothing on an error, so the other members and the host's own check decide.
 */
export type OnThrow = 'refuse' | 'pass';

/** A hook that may run in a set: its reply and what its throw means. */
export interface SetMember {
  readonly reply: MemberReplyOf;
  readonly onThrow: OnThrow;
  /**
   * `after` for a member that acts on the call rather than only answering it (the sandbox writer, T6012): it runs only
   * once every other member answered and none refused, so a call any guard refuses is never run in its place.
   */
  readonly stage?: 'after' | undefined;
  /**
   * The member's reply to a call in a folder tied to no team, where every other member prints nothing: only the sandbox
   * writer's bootstrap (T6012 D4) answers there. Undefined for a member that answers only inside a team's projects.
   */
  readonly outside?: ((runtime: CliRuntime, event: HookEvent) => Promise<HookReply | undefined>) | undefined;
}

/**
 * What the set's members take from the CLI: route-allow's command table and the sandbox writer's run of a command,
 * given so this module never imports run.ts.
 */
export type GuardSetDeps = RouteAllowDeps & SandboxWriterDeps;

const guardMember = (reply: MemberReplyOf): SetMember => ({ reply, onThrow: 'refuse' });
const passMember = (reply: MemberReplyOf): SetMember => ({ reply, onThrow: 'pass' });

/**
 * The hooks a set may name, each with its reply and failure mode. guard-runner.ts `SET_GUARDS` names the same
 * (hook-guard-set.test.ts holds the two equal), since the runner may import nothing.
 */
export function setMembersOf(deps: GuardSetDeps): ReadonlyMap<string, SetMember> {
  return new Map<string, SetMember>([
    ['push-guard', guardMember(async (runtime, guard, event) => (await pushGuard()).pushGuardReplyOf(runtime, guard, event))],
    ['package-guard', guardMember(async (runtime, guard, event) => (await packageGuard()).packageGuardReplyOf(runtime, guard, event))],
    ['secret-guard', guardMember(async (runtime, guard, event) => (await secretGuard()).secretGuardReplyOf(runtime, guard, event))],
    ['db-write-guard', guardMember(async (runtime, guard, event) => (await dbWriteGuard()).dbWriteGuardReplyOf(runtime, guard, event))],
    ['exec-guard', guardMember(async (runtime, guard, event) => (await execGuard()).execGuardReplyOf(runtime, guard, event))],
    ['pass-record-guard', guardMember(async (_runtime, guard, event) => (await passRecordGuard()).passRecordGuardReplyOf(event, () => Promise.resolve(guard)))],
    ['install-guard', guardMember(async (runtime, _guard, event) => (await installGuard()).installGuardReplyOf(runtime, event))],
    ['service-role-guard', guardMember(async (runtime, guard, event) => (await serviceRoleGuard()).serviceRoleGuardReplyOf(runtime, guard, event))],
    ['picker-guard', passMember(async (runtime, _guard, event) => (await pickerGuard()).pickerGuardReplyOf(runtime, event))],
    ['readonly-allow', passMember(async (runtime, _guard, event) => (await readonlyAllow()).readonlyAllowReplyOf(runtime, event))],
    ['route-allow', passMember(async (runtime, _guard, event) => (await routeAllow()).routeAllowReplyOf(runtime, event, deps))],
    [
      'sandbox-writer',
      {
        reply: async (runtime, guard, event) => (await sandboxWriter()).sandboxWriterReplyOf(runtime, guard, event, deps),
        onThrow: 'refuse',
        stage: 'after',
        outside: async (runtime, event) => (await sandboxWriter()).sandboxBootstrapReplyOf(runtime, event, deps),
      },
    ],
  ]);
}

/**
 * One member's answer: what it replied, or why it could not, a throw caught so the other members still answer. A
 * `pass` member's throw is no answer.
 */
async function answerOf(name: string, member: SetMember, reply: () => Promise<HookReply | undefined> | HookReply | undefined): Promise<GuardAnswer> {
  try {
    return { guard: name, kind: 'replied', reply: await reply() };
  } catch (error) {
    if (member.onThrow === 'pass') {
      return { guard: name, kind: 'replied', reply: undefined };
    }
    return { guard: name, kind: 'failed', cause: errorMessage(error).split(/\r?\n/u, 1)[0] ?? '' };
  }
}

/**
 * PreToolUse on the tools the named members watch: runs them on the one call and prints their combined reply. Outside
 * a team's projects only the members with an `outside` reply answer, so a set of guards alone prints nothing there, as
 * each guard's own hook does; for input that is no hook payload it prints nothing.
 */
export function guardSet(deps: GuardSetDeps): (args: ParsedArgs, runtime: CliRuntime) => Promise<ExitCode> {
  return guardSetOf(setMembersOf(deps));
}

/** The set over the given members, for a spec of a member's failure mode; `guardSet` gives it the shipped ones. */
export function guardSetOf(members: ReadonlyMap<string, SetMember>): (args: ParsedArgs, runtime: CliRuntime) => Promise<ExitCode> {
  return async (args, runtime) => {
    const named = membersNamed(args, members, 'guard');
    const { event } = await readHookInput(runtime);
    if (event === undefined) {
      return EXIT.ok;
    }
    const guard = await guardLoadOf(event.cwd, runtime);
    if (guard === undefined) {
      const outside = named.flatMap(([name, member]) => {
        const reply = member.outside;
        return reply === undefined ? [] : [answerOf(name, member, () => reply(runtime, event))];
      });
      writeReply(runtime, 'tool-start', combinedGuardReply(await Promise.all(outside)));
      return EXIT.ok;
    }
    const answersOf = (stage: SetMember['stage']): Promise<GuardAnswer[]> =>
      Promise.all(named.filter(([, member]) => member.stage === stage).map(([name, member]) => answerOf(name, member, () => member.reply(runtime, guard, event))));
    const first = await answersOf(undefined);
    const refused = refusalOf(combinedGuardReply(first)?.verdict) !== undefined;
    const after = refused ? [] : await answersOf('after');
    writeReply(runtime, 'tool-start', combinedGuardReply([...first, ...after]));
    return EXIT.ok;
  };
}
