import type { TurnFailure } from '../ports/host/index.ts';
import type { ApiErrorState } from './entry.ts';

/**
 * The class of a failed turn as its entry holds it. An entry written before the class was kept has only the host's
 * code, so the codes such entries can hold are sorted here: this is the history of the file's format, not a host's
 * table, which its adapter owns (`HookBridge.turnFailureOf`). It takes no new code.
 */
const WRITTEN_BEFORE: ReadonlyMap<string, TurnFailure> = new Map<string, TurnFailure>([
  ['server_error', 'transient'],
  ['overloaded', 'transient'],
  ['rate_limit', 'usage-limit'],
  ['authentication_failed', 'login'],
  ['unknown', 'unnamed'],
]);

/** Why the turn failed: the class its entry names, else the one its code had before entries kept a class. */
export function failureOf(apiError: ApiErrorState): TurnFailure {
  const { code, failure } = apiError;
  if (failure !== undefined) {
    return failure;
  }
  return code === undefined ? 'unnamed' : (WRITTEN_BEFORE.get(code) ?? 'lasting');
}
