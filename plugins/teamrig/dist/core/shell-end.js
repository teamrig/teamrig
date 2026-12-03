import { constants } from 'node:os';
/** The end Node reports on `close`: a code, or no code and the signal that stopped the process. */
export function endOf(code, signal) {
    return code === null ? { kind: 'signal', signal: signal ?? 'an unknown signal' } : { kind: 'exited', code };
}
/** The exit code a shell reports for `end`: the program's own, or 128 + the signal's number (SIGTERM's when unknown). */
export function exitCodeOfEnd(end) {
    if (end.kind === 'exited') {
        return end.code;
    }
    const signals = constants.signals;
    const num = Object.hasOwn(signals, end.signal) ? signals[end.signal] : undefined;
    return num === undefined ? 128 + 15 : 128 + num;
}
