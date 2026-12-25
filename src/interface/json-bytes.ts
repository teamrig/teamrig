/** Measures with the web's encoder: the interface imports no Node built-in, so any reader can run it. */
const UTF8 = new TextEncoder();

/** The UTF-8 bytes of `value`'s JSON, which a paged document counts its page in. */
export function jsonBytesOf(value: object): number {
  return UTF8.encode(JSON.stringify(value)).byteLength;
}
