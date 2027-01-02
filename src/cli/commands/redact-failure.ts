import { KIT_NAME } from '../../core/home.ts';
import type { HookEvent, HookReply, ToolAnswer } from '../../ports/host/index.ts';
import { hooksOf } from '../host.ts';
import type { CliRuntime } from '../runtime.ts';
import { guardLoadOf } from './hook-guard-load.ts';

/**
 * What stands in for a tool's result when the secret redactor could not check it (T7943): the result is withheld whole
 * and the model told so. It imports nothing of the redactor, whose modules may be what failed to load, and copies
 * nothing from the result, nor from the error, whose message may quote it.
 */

/** The text the model reads in place of a result the redactor could not check. */
export const WITHHELD_NOTICE =
  `${KIT_NAME}: the secret redactor failed on this result, so it was withheld whole, unchecked. The call itself ran. ` +
  'Fix: update the teamrig plugin and restart the session; if that does not clear it, tell your lead.';

/** An error's class alone, for the one stderr line: its message may hold a piece of the result. */
export function errorClassOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Whether the team has redaction on: off only where a loaded config says so, as a config that cannot be read turns no guard off. */
async function redactionOn(runtime: CliRuntime, event: HookEvent): Promise<boolean> {
  try {
    const guard = await guardLoadOf(event.cwd, runtime);
    if (guard === undefined) {
      return false;
    }
    return guard.load?.status === 'loaded' ? guard.load.config.secretGuard.redact : true;
  } catch {
    return true;
  }
}

/** The notice in the plain form of `answer`'s own kind, for a host whose bridge names no stand-in. */
function plainAnswerOf(answer: ToolAnswer, notice: string): ToolAnswer {
  if (typeof answer === 'string') {
    return notice;
  }
  return Array.isArray(answer) ? [{ type: 'text', text: notice }] : { output: notice };
}

/**
 * The reply for a call whose result the redactor could not check: the host's stand-in answer where it takes a replaced
 * one, a block where it drops a blocked one whole, and none where neither holds, outside a team's projects, or with
 * `secretGuard.redact` off.
 */
export async function withheldReplyOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  const { call } = event;
  if (call === undefined || (call.replaceable === undefined && call.withheldOnBlock === undefined)) {
    return undefined;
  }
  if (!(await redactionOn(runtime, event))) {
    return undefined;
  }
  if (call.replaceable === undefined) {
    return { verdict: { kind: 'block', reason: WITHHELD_NOTICE } };
  }
  return { toolOutput: hooksOf(runtime).withheldAnswer?.(call, WITHHELD_NOTICE) ?? plainAnswerOf(call.replaceable, WITHHELD_NOTICE) };
}
