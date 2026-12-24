/**
 * One label of a host name in lowercase: letters, digits and inner hyphens, at most 63 characters. Held to it, a name
 * has no dot, slash or colon, so put before a fixed domain it spells only a host under that domain.
 */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Whether `text` is one lowercase host label. */
export function isHostLabel(text: string): boolean {
  return HOST_LABEL.test(text);
}

/** The longest name DNS takes. */
const MAX_HOST_NAME = 253;

/**
 * Whether `text` is the lowercase name of one public host: two labels or more, with no scheme, port, path or closing
 * dot. The last label starts with a letter, as every top-level domain does, so no way to write an IP address is one
 * (`127.0.0.1`, `10.0.0.0x1`).
 */
export function isHostName(text: string): boolean {
  const labels = text.split('.');
  return text.length <= MAX_HOST_NAME && labels.length > 1 && labels.every(isHostLabel) && /^[a-z]/.test(labels.at(-1) ?? '');
}
