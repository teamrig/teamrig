/**
 * Whether `automode install` stands on this machine for a team (T6902): `installed`, `missing` (never installed, or
 * partly gone) or `wiped` (teamrig wrote its allow rules into this settings file, and the file now holds none of them
 * nor any of the team's lines: something rewrote it whole, as a host's own setup may). The core decides it from what
 * the host permissions port reads, so every AI CLI answers the same way; a host where install writes nothing reads as
 * installed. Lines that are there but out of date stay the AUTOMODE-STALE check's.
 */

/** What the settings file and teamrig's allow record say of one team's install. */
export interface InstallReading {
  /** The team's lines install would write in the trusted routes setting; none on a host without one. */
  readonly wantedLines: readonly string[];
  /** The team's tagged lines the file holds now, current or not. */
  readonly heldLines: readonly string[];
  /** teamrig's synced allow rules the file lacks (`allowRulesProbe`). */
  readonly missingRules: readonly string[];
  /** How many synced allow rules install would write; none on a host where it syncs none. */
  readonly wantedRules: number;
  /** The rules teamrig's allow record says a sync wrote into this file. */
  readonly owned: readonly string[];
  /** The allow rules the file holds now. */
  readonly allow: readonly string[];
}

export type InstallState =
  | { readonly kind: 'installed' }
  | { readonly kind: 'missing'; readonly missingRules: number; readonly missingLines: boolean }
  | { readonly kind: 'wiped'; readonly lostRules: number };

/** The state of one team's install, from what its settings file and the allow record hold. */
export function installStateOf(reading: InstallReading): InstallState {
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
