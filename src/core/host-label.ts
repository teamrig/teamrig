/**
 * One label of a host name in lowercase: letters, digits and inner hyphens, at most 63 characters. Held to it, a name
 * has no dot, slash or colon, so put before a fixed domain it spells only a host under that domain.
 */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Whether `text` is one lowercase host label. */
export function isHostLabel(text: string): boolean {
  return HOST_LABEL.test(text);
}
