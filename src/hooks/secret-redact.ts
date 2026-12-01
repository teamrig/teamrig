import type { ConfigLoad } from '../config/load.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { KIT_NAME } from '../core/home.ts';
import type { HookEvent } from '../ports/host/index.ts';
import { EnvAssignments } from '../secret-guard/env-assignments.ts';
import { ToolOutputRedactor, type Redaction, type SecretFinder } from '../secret-guard/redactor.ts';
import type { SecretRules } from '../secret-guard/rules.ts';

/**
 * The finders and redactor shared by `hook secret-redact` and `teamrig redact-exec`, so both paths redact the exact
 * same secret shapes and variable assignments.
 */
export function secretFindersOf(rules: SecretRules): readonly SecretFinder[] {
  return [rules.shapes, new EnvAssignments(rules.names)];
}

export function redactorOf(rules: SecretRules): ToolOutputRedactor {
  return new ToolOutputRedactor(secretFindersOf(rules));
}

/**
 * The secret redactor (T1369 R7): after a tool runs, each secret its result holds is replaced before the model and the
 * transcript see it, and the model is told which kinds were found, never a value, and who rotates them (R8: in which
 * register task).
 */

/** A result the redactor scans: the tool that gave it, as its host names it for the incident log, and the result object. */
export interface RedactableResult {
  readonly tool: string;
  readonly response: JsonRecord;
}

/**
 * The result to redact: the answer of the event's call where its host takes a replacement for it (T1369), since the
 * replacement must keep the answer's shape; undefined for any other call's, which stays as it is.
 */
export function redactableResultOf(event: HookEvent): RedactableResult | undefined {
  const { call } = event;
  return call?.replaceable === undefined ? undefined : { tool: call.name, response: call.replaceable };
}

/**
 * The result to withhold (T5569): the answer of the event's call where its host takes no replacement for it but takes
 * it from the model whole when the hook blocks after the call; undefined where `redactableResultOf` gives one, and where
 * a block leaves the answer in place. An answer that is no object is scanned as `{ output: <answer> }`.
 */
export function withheldResultOf(event: HookEvent): RedactableResult | undefined {
  const { call } = event;
  if (call === undefined || call.replaceable !== undefined || call.withheldOnBlock === undefined) {
    return undefined;
  }
  const answer = call.withheldOnBlock;
  return { tool: call.name, response: isRecord(answer) ? answer : { output: answer } };
}

/** What became of one kind's rotation (T1369 R8): the task that has it rotated, or why none was filed. */
export type Rotation = { readonly kind: string; readonly task: string } | { readonly kind: string; readonly problem: string };

/** Who rotates a leaked secret: the team's security reviewer, else its lead; "the lead" when the config did not load. */
export function rotatorOf(load: ConfigLoad | undefined): string {
  return load?.status === 'loaded' ? (load.config.roles.securityReviewer ?? load.config.roles.lead) : 'the lead';
}

const distinct = (values: readonly string[]): string => [...new Set(values)].join(', ');

/**
 * What the model does about the leak: nothing more where every kind has its rotation task, which it is told; else it
 * asks the rotator for one, told why filing it failed.
 */
export function rotationText(rotator: string, rotations: readonly Rotation[]): string {
  const tasks = rotations.flatMap((rotation) => ('task' in rotation ? [rotation.task] : []));
  const problems = rotations.flatMap((rotation) => ('problem' in rotation ? [rotation.problem] : []));
  if (problems.length === 0) {
    return `${rotator} rotates it in ${distinct(tasks)}.`;
  }
  const ask = `ask ${rotator} to rotate ${tasks.length === 0 ? 'it' : 'the rest'} with a register task (filing one failed: ${distinct(problems)}).`;
  return tasks.length === 0 ? ask : `${rotator} rotates it in ${distinct(tasks)}; ${ask}`;
}

/** The line for the model: the kinds found, never a value, what becomes of them, and whether part of the result went unscanned. */
export function redactedLine(redaction: Pick<Redaction, 'classes' | 'cut'>, rotation: string): string {
  const line = leakLine(redaction.classes, 'redacted', rotation);
  return redaction.cut ? `${line} Part of the result was past the scan's cap and was not checked.` : line;
}

/**
 * The line for the model in place of a withheld result (T5569): the kinds found, never a value, what becomes of them,
 * and how to get the rest. The whole result is withheld, so no part the scan's cap left unchecked reaches the model.
 */
export function withheldLine(redaction: Pick<Redaction, 'classes'>, rotation: string): string {
  return `${leakLine(redaction.classes, 'withheld whole', rotation)} To see the rest of the result, run the step again so that its output leaves the secret out.`;
}

function leakLine(classes: readonly string[], done: string, rotation: string): string {
  return `${KIT_NAME}: this result held a secret (${classes.join(', ')}); it was ${done} before you saw it. Treat it as leaked: ${rotation} Do not print it again.`;
}
