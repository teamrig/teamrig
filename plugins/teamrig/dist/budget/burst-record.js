/**
 * The record of a burst (src/budget/burst.ts says what one is and decides when it may start): its shape in the log,
 * and which burst or rush the records hold in force. It imports nothing, since every guard hook reads it at its
 * start through the team's config (src/cli/kit.ts); the week, pace and work readers a burst's start needs stay in
 * burst.ts.
 */
export const BURST_KINDS = ['surplus', 'deadline', 'rush'];
export function isBurstKind(value) {
    return BURST_KINDS.some((kind) => kind === value);
}
export function isBurst(record) {
    return record.kind !== 'end';
}
/** Whether the burst is over at `now`: ended by the lead, by its time or, when the week's use is known, by its stop %. */
export function isBurstOver(burst, records, now, usedPct) {
    if (now >= burst.endsAt || (usedPct !== undefined && usedPct >= burst.stopPct)) {
        return true;
    }
    return records.some((record) => record.kind === 'end' && record.burstAt === burst.at && record.at <= now);
}
/** The burst in force at `now`: the newest one started by now, unless it is over. */
export function activeBurst(records, now, usedPct) {
    const newest = records.filter(isBurst).filter((burst) => burst.at <= now).at(-1);
    return newest === undefined || isBurstOver(newest, records, now, usedPct) ? undefined : newest;
}
export function isRush(burst) {
    return burst.kind === 'rush' && burst.goal !== undefined;
}
/** The rush in force at `now`: the burst in force (`activeBurst`) when it is a rush. */
export function activeRush(records, now, usedPct) {
    const inForce = activeBurst(records, now, usedPct);
    return inForce !== undefined && isRush(inForce) ? inForce : undefined;
}
/** The reason on the end record the budget hook writes for a rush past its stop %. */
export const RUSH_STOP_REASON = 'the week reached its stop %';
/**
 * The rush the log alone still holds in force though the week is past its stop %: the one whose end the budget hook
 * writes down, since the overlay (`openKit`) reads only the log.
 */
export function rushPastStop(records, now, usedPct) {
    const byLog = activeRush(records, now, undefined);
    return byLog !== undefined && activeBurst(records, now, usedPct) === undefined ? byLog : undefined;
}
/** The `at` of every burst over at `now`, so the hires each one made are due to retire. */
export function burstsOver(records, now, usedPct) {
    return new Set(records
        .filter(isBurst)
        .filter((burst) => isBurstOver(burst, records, now, usedPct))
        .map((burst) => burst.at));
}
