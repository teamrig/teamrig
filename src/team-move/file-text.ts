/**
 * Whether a team file's bytes go in a bundle as text or byte for byte (T6642): text is tokenized and scanned line by
 * line, anything else (an image, an archive, a file in another encoding) is carried exactly as it is.
 */

// fatal: invalid UTF-8 throws instead of turning into U+FFFD, which would change the bytes on the way back;
// ignoreBOM: a leading byte order mark stays in the text, so the text's UTF-8 is the file byte for byte.
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The file's text when its bytes are valid UTF-8 holding no NUL; undefined when they must be carried as bytes. */
export function textOfBytes(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) {
    return undefined;
  }
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    return undefined;
  }
}
