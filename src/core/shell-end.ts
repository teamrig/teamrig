import { constants } from 'node:os';

/** How a shell command or a program ended: its exit code, or the signal that stopped it. */
export type ShellEnd = { readonly kind: 'exited'; readonly code: number } | { readonly kind: 'signal'; readonly signal: string };

/** The end Node reports on `close`: a code, or no code and the signal that stopped the process. */
export function endOf(code: number | null, signal: string | null): ShellEnd {
  return code === null ? { kind: 'signal', signal: signal ?? 'an unknown signal' } : { kind: 'exited', code };
}

/** The exit code a shell reports for `end`: the program's own, or 128 + the signal's number (SIGTERM's when unknown). */
export function exitCodeOfEnd(end: ShellEnd): number {
  if (end.kind === 'exited') {
    return end.code;
  }
  const signals: Readonly<Record<string, number>> = constants.signals;
  const num = Object.hasOwn(signals, end.signal) ? signals[end.signal] : undefined;
  return num === undefined ? 128 + 15 : 128 + num;
}

/** `end` as the words after a program's name: `exited 3`, `was stopped (SIGTERM)`. */
export function endText(end: ShellEnd): string {
  return end.kind === 'exited' ? `exited ${end.code}` : `was stopped (${end.signal})`;
}
