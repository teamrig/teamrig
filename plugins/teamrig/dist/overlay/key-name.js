// The overlay key a team names in its config (open.overlayKey, T6118): Ctrl with a letter, \ or ], each sent by the
// terminal as one C0 control byte, which the key scanner reads outside escape sequences and pastes.
import { DEFAULT_OVERLAY_KEY } from "./key-scanner.js";
/** Ctrl keys whose byte is also another key's or ends a terminal's reply, so the scanner could not tell them apart. */
const SHARED_BYTES = new Map([
    ['G', "it is BEL, which ends a terminal's OSC replies"],
    ['H', 'it is the byte Backspace sends'],
    ['I', 'it is the byte Tab sends'],
    ['J', 'it is the byte Enter sends in some terminals'],
    ['M', 'it is the byte Enter sends'],
]);
const NAMES_READ = 'expected Ctrl+ with a letter, \\ or ], such as Ctrl+]';
/** Reads Ctrl+ with a letter, \ or ], in any case, into the key's byte, its kitty keyboard protocol code and its shown name. */
export function overlayKeyOf(name) {
    const char = /^ctrl\+(.)$/i.exec(name.trim())?.[1]?.toUpperCase();
    if (char === undefined || !/^[A-Z\\\]]$/.test(char)) {
        return { kind: 'refused', why: NAMES_READ };
    }
    const shared = SHARED_BYTES.get(char);
    if (shared !== undefined) {
        return { kind: 'refused', why: 'Ctrl+' + char + ' cannot be the overlay key: ' + shared };
    }
    // A Ctrl key's byte is its character's low five bits; the kitty protocol names it by the unshifted character.
    const key = { bytes: String.fromCharCode(char.charCodeAt(0) & 0x1f), kittyCode: char.toLowerCase().charCodeAt(0), name: 'Ctrl+' + char };
    return { kind: 'key', key };
}
/**
 * The key a config names, or the default key for a name overlayKeyOf refuses: the config parse refuses such a name and
 * keeps the default, so a loaded config never holds one.
 */
export function namedOverlayKey(name) {
    const read = overlayKeyOf(name);
    return read.kind === 'key' ? read.key : DEFAULT_OVERLAY_KEY;
}
