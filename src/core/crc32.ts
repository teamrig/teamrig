/** The reversed IEEE 802.3 polynomial, the one zlib, PNG and Ethernet use. */
const POLYNOMIAL = 0xedb88320;

/** The CRC of each byte value, so the checksum takes one lookup per byte instead of eight shifts. */
const TABLE: readonly number[] = Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc & 1) === 1 ? POLYNOMIAL ^ (crc >>> 1) : crc >>> 1;
  }
  return crc >>> 0;
});

/**
 * The CRC32 (IEEE, as zlib computes it) of `text`'s UTF-8 bytes, as an unsigned 32-bit number. Written here rather than
 * taken from a runtime's zlib because core code imports no runtime module.
 */
export function crc32Of(text: string): number {
  let crc = 0xffffffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc = (TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
