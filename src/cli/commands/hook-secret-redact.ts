import { secretGuardOf, secretPatternsOf } from '../../hooks/secret-guard.ts';
import { redactableResultOf, redactedLine, redactorOf, rotationText, rotatorOf, withheldLine, withheldResultOf } from '../../hooks/secret-redact.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { secretRulesOf } from '../../secret-guard/rules.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { secretFilesOf } from '../host.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { guardLoadOf } from './hook-guard-load.ts';
import { readHookInput } from './hook-input.ts';
import { writeReply } from '../hook-reply.ts';
import { fileRotations } from './secret-rotation.ts';

/**
 * PostToolUse on Bash, PowerShell, Read and Grep (T1369 R7): replaces each secret the tool's result holds before the
 * model and the transcript see it, by the write-time shapes, the team's own patterns and the value of a secret variable.
 * A helper's calls are redacted too. Where the host takes no replaced answer but drops a blocked one whole, a result
 * holding a secret is blocked instead, the line for the model in its place (T5569). Each kind found gets a rotation
 * task (R8, see `fileRotations`), named in the line for the model, save a kind whose every value failed its issuer's
 * check digits, which is only masked (T4805). A broken config keeps the defaults; outside a
 * team's projects, or with `secretGuard.redact` off, it prints nothing.
 */
export async function secretRedact(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  writeReply(runtime, 'tool-end', event === undefined ? undefined : await secretRedactReplyOf(runtime, event));
  return EXIT.ok;
}

/** The secret-redact hook's reply to this call, alone or in a `hook after` set: the redacted result and its line, or none. */
export async function secretRedactReplyOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  const guard = await guardLoadOf(event.cwd, runtime);
  if (guard === undefined) {
    return undefined;
  }
  const config = secretGuardOf(guard.load);
  const replaced = redactableResultOf(event);
  const result = replaced ?? withheldResultOf(event);
  if (!config.redact || result === undefined) {
    return undefined;
  }
  const rules = secretRulesOf(config, runtime.userHome, runtime.platform, secretFilesOf(runtime), secretPatternsOf(guard.load));
  const redaction = redactorOf(rules).redact(result.response);
  if (redaction.classes.length === 0) {
    return undefined;
  }
  const rotation =
    redaction.rotate.length === 0
      ? ''
      : rotationText(rotatorOf(guard.load), await fileRotations(runtime, event, { tool: result.tool, kinds: redaction.rotate, accounts: redaction.accounts }));
  return replaced === undefined
    ? { verdict: { kind: 'block', reason: withheldLine(redaction, rotation) } }
    : { toolOutput: redaction.response, context: redactedLine(redaction, rotation) };
}
