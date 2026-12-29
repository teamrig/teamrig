/**
 * Why a turn failed, under teamrig's own names, so no host's error word decides a rule of the core (T8061):
 * `transient` a later try may pass; `unnamed` the host named no reason, or one its adapter does not know;
 * `usage-limit` the plan's window is full until its reset; `login` the login is missing or expired; `too-long` the
 * answer passed its length limit; `lasting` the same request fails the same way again.
 */
export const TURN_FAILURES = ['transient', 'unnamed', 'usage-limit', 'login', 'too-long', 'lasting'] as const;

export type TurnFailure = (typeof TURN_FAILURES)[number];

export function isTurnFailure(value: unknown): value is TurnFailure {
  return TURN_FAILURES.some((failure) => failure === value);
}
