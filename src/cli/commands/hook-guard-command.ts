import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { writeReply } from '../hook-reply.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { guardLoadOf, hookTeam, type GuardLoad } from './hook-guard-load.ts';
import { readHookInput } from './hook-input.ts';

/**
 * The `hook <guard>` command each guard runs as, built from its reply alone. Each guard has its own module
 * (`hook-<guard>.ts`), so a host's run of one guard loads that guard's code and never the other guards' or the
 * lifecycle hooks' (T6807).
 */

/** A guard's reply to one call before it runs, as its own hook and its member of `hook guards` both build it. */
export type GuardReplyOf = (runtime: CliRuntime, guard: GuardLoad, event: HookEvent) => Promise<HookReply | undefined> | HookReply | undefined;

/** A guard's reply that reads no team config, only the call and the runtime. */
export type TeamGuardReplyOf = (runtime: CliRuntime, event: HookEvent) => Promise<HookReply | undefined>;

/** A `hook <name>` command. */
export type HookCommand = (args: ParsedArgs, runtime: CliRuntime) => Promise<ExitCode>;

/**
 * The hook of a guard that reads the team's config load: outside a team's projects, or for input that is no hook
 * payload, it prints nothing.
 */
export function guardHook(replyOf: GuardReplyOf): HookCommand {
  return async (args, runtime) => {
    noPositionals(args);
    const { event } = await readHookInput(runtime);
    const guard = await guardLoadOf(event?.cwd, runtime);
    if (guard === undefined || event === undefined) {
      return EXIT.ok;
    }
    writeReply(runtime, 'tool-start', await replyOf(runtime, guard, event));
    return EXIT.ok;
  };
}

/**
 * The hook of a guard that only needs the call to come from a team's projects, never its config load, so a broken or
 * missing config is no way around it; elsewhere, or for input that is no hook payload, it prints nothing.
 */
export function teamGuardHook(replyOf: TeamGuardReplyOf): HookCommand {
  return async (args, runtime) => {
    noPositionals(args);
    const { event } = await readHookInput(runtime);
    if (event === undefined || (await hookTeam(event.cwd, runtime)).kind === 'none') {
      return EXIT.ok;
    }
    writeReply(runtime, 'tool-start', await replyOf(runtime, event));
    return EXIT.ok;
  };
}
