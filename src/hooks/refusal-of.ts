import { isRecord, recordField, stringField } from '../core/guards.ts';

/** The hook events whose refusal stops one tool call, the only ones the security reviewer judges. */
export type RefusalEvent = 'PreToolUse' | 'PermissionRequest';

/** A tool call a hook refused, and the reason the session read. */
export interface Refusal {
  readonly event: RefusalEvent;
  readonly reason: string;
}

function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/**
 * The refusal a hook's stdout line carries: a PreToolUse `deny` or a PermissionRequest `deny`. An allow, an ask, a
 * Stop block, a prompt block, added context and anything that is not JSON give undefined: a Stop block only holds the
 * turn, and a prompt blocked for a secret must never travel to another inbox.
 */
export function refusalOf(line: string): Refusal | undefined {
  const output = parsed(line.trim());
  const specific = isRecord(output) ? recordField(output, 'hookSpecificOutput') : undefined;
  if (specific === undefined) {
    return undefined;
  }
  const event = stringField(specific, 'hookEventName');
  if (event === 'PreToolUse' && stringField(specific, 'permissionDecision') === 'deny') {
    return { event, reason: stringField(specific, 'permissionDecisionReason') ?? '' };
  }
  const decision = recordField(specific, 'decision');
  if (event === 'PermissionRequest' && decision !== undefined && stringField(decision, 'behavior') === 'deny') {
    return { event, reason: stringField(decision, 'message') ?? '' };
  }
  return undefined;
}

/** The first refusal among a hook's stdout lines, or undefined when none refused. */
export function refusalAmong(lines: readonly string[]): Refusal | undefined {
  for (const line of lines) {
    const found = refusalOf(line);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}
