/**
 * Whether `automode install` stands on this machine for a team (T6902): `installed`, `missing` (never installed, or
 * partly gone) or `wiped` (teamrig wrote its allow rules into this settings file, and the file now holds none of them
 * nor any of the team's lines: something rewrote it whole, as a host's own setup may). The core decides it from what
 * the host permissions port reads, so every AI CLI answers the same way; a host where install writes nothing reads as
 * installed. Lines that are there but out of date stay the AUTOMODE-STALE check's.
 */
/** The state of one team's install, from what its settings file and the allow record hold. */
export function installStateOf(reading) {
    const linesAbsent = reading.wantedLines.length > 0 && reading.heldLines.length === 0;
    const rulesAbsent = reading.wantedRules > 0 && reading.missingRules.length > 0;
    if (!linesAbsent && !rulesAbsent) {
        return { kind: 'installed' };
    }
    const ownedHeld = reading.owned.filter((rule) => reading.allow.includes(rule)).length;
    if (reading.owned.length > 0 && ownedHeld === 0 && reading.heldLines.length === 0) {
        return { kind: 'wiped', lostRules: reading.owned.length };
    }
    return { kind: 'missing', missingRules: rulesAbsent ? reading.missingRules.length : 0, missingLines: linesAbsent };
}
