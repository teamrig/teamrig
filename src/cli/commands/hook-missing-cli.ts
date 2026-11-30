import { KIT_NAME } from '../../core/home.ts';
import { missingCliLine, missingCliOf } from '../../hooks/missing-cli.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { stepsIfKnown } from '../host.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readHookInput } from './hook-input.ts';
import { writeReply } from '../hook-reply.ts';

/**
 * PostToolUse and PostToolUseFailure on Bash and PowerShell: after a call whose shell did not find the bare
 * command, hands the model one line to run this CLI by its path for the rest of the session (hooks/missing-cli.ts).
 * It runs for any session, in a team or not, and opens no team; for any other call it prints nothing.
 */
export async function missingCli(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  const on = event === undefined ? undefined : missingCliOf(event);
  if (on !== undefined) {
    writeReply(runtime, on, missingCliReply(runtime));
  }
  return EXIT.ok;
}

/** The missing-cli hook's reply to this call, alone or in a `hook after` set: the line to run the CLI by its path, or none. */
export function missingCliReplyOf(runtime: CliRuntime, event: HookEvent): HookReply | undefined {
  return missingCliOf(event) === undefined ? undefined : missingCliReply(runtime);
}

function missingCliReply(runtime: CliRuntime): HookReply {
  return { context: missingCliLine(runtime.self.script, KIT_NAME, stepsIfKnown(runtime)) };
}
