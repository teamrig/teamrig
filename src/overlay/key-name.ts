// The overlay key a team names in its config (open.overlayKey, T6118): Ctrl with a letter, \ or ], each sent by the
// terminal as one C0 control byte, which the key scanner reads outside escape sequences and pastes.
import { DEFAULT_OVERLAY_KEY, type OverlayKey } from './key-scanner.ts';

/**
 * Ctrl keys the overlay key cannot be: their byte is also another key's or ends a terminal's reply, so the scanner could
 * not tell them apart; or the AI CLI and the terminal need the key itself, which the overlay would take from them.
 */
const REFUSED_KEYS: ReadonlyMap<string, string> = new Map([
  ['C', 'the AI CLI needs it to interrupt'],
  ['D', 'the AI CLI needs it to end its input'],
  ['G', "it is BEL, which ends a terminal's OSC replies"],
  ['H', 'it is the byte Backspace sends'],
  ['I', 'it is the byte Tab sends'],
  ['J', 'it is the byte Enter sends in some terminals'],
  ['M', 'it is the byte Enter sends'],
  ['Q', 'the terminal needs it to resume output (flow control)'],
  ['S', 'the terminal needs it to stop output (flow control)'],
  ['Z', 'the AI CLI needs it to suspend'],
]);

const NAMES_READ = 'expected Ctrl+ with a letter, \\ or ], such as Ctrl+]';

/** A named key read, or why it cannot be the overlay key. */
export type OverlayKeyRead = { readonly kind: 'key'; readonly key: OverlayKey } | { readonly kind: 'refused'; readonly why: string };

/** Reads Ctrl+ with a letter, \ or ], in any case, into the key's byte, its kitty keyboard protocol code and its shown name. */
export function overlayKeyOf(name: string): OverlayKeyRead {
  const char = /^ctrl\+(.)$/i.exec(name.trim())?.[1]?.toUpperCase();
  if (char === undefined || !/^[A-Z\\\]]$/.test(char)) {
    return { kind: 'refused', why: NAMES_READ };
  }
  const refused = REFUSED_KEYS.get(char);
  if (refused !== undefined) {
    return { kind: 'refused', why: 'Ctrl+' + char + ' cannot be the overlay key: ' + refused };
  }
  // A Ctrl key's byte is its character's low five bits; the kitty protocol names it by the unshifted character.
  const key: OverlayKey = { bytes: String.fromCharCode(char.charCodeAt(0) & 0x1f), kittyCode: char.toLowerCase().charCodeAt(0), name: 'Ctrl+' + char };
  return { kind: 'key', key };
}

/**
 * The key a config names, or the default key for a name overlayKeyOf refuses: the config parse refuses such a name and
 * keeps the default, so a loaded config never holds one.
 */
export function namedOverlayKey(name: string): OverlayKey {
  const read = overlayKeyOf(name);
  return read.kind === 'key' ? read.key : DEFAULT_OVERLAY_KEY;
}
