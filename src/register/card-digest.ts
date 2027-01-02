import { ownerPostsParts, type OwnerPosts } from './owner-posts.ts';

/**
 * The digest of what a decision card asks (#1517): SHA-256, as lowercase hex, over the UTF-8 bytes of
 * `JSON.stringify([question, options, recommend])`, with the posts' parts (ownerPostsParts) as a fourth element only
 * on a card that asks for posts (T8018), so every other card keeps the digest it always had. `owner decide --read
 * <digest>` binds the owner's answer to the card the pane showed, so an option number never lands on a card edited in
 * between. The read entry re-exports it, so the pane computes the same value; it is plain code whose imports are as
 * plain, as a reader may run without Node built-ins (`read/index.test.ts`), and synchronous, as the register's policy is.
 */

/** The parts of a card its digest reads: the same a security verdict pins (verdictReadOf). */
export interface DigestedCard {
  readonly question: string;
  readonly options: readonly string[];
  readonly recommend: string;
  readonly posts?: OwnerPosts;
}

/** `card`'s digest: 64 lowercase hex characters. */
export function cardDigest(card: DigestedCard): string {
  const asked = [card.question, [...card.options], card.recommend, ...(card.posts === undefined ? [] : [ownerPostsParts(card.posts)])];
  return sha256Hex(new TextEncoder().encode(JSON.stringify(asked)));
}

/** True when `text` has a digest's shape: 64 hex characters, either case. */
export function isCardDigest(text: string): boolean {
  return /^[0-9a-f]{64}$/i.test(text);
}

// FIPS 180-4's round constants: the first 32 bits of the fractional parts of the cube roots of the first 64 primes.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7,
  0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of `bytes` as lowercase hex (FIPS 180-4); the spec holds it to node:crypto's. */
function sha256Hex(bytes: Uint8Array): string {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  // The message, a 1 bit, zeros, then its length in bits as a 64-bit big-endian number, to a multiple of 64 bytes.
  const blocks = Math.ceil((bytes.length + 9) / 64);
  const padded = new Uint8Array(blocks * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bits = bytes.length * 8;
  view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - 4, bits >>> 0);
  const w = new Uint32Array(64);
  for (let block = 0; block < blocks; block++) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getUint32(block * 64 + t * 4);
    }
    for (let t = 16; t < 64; t++) {
      const x = wordAt(w, t - 15);
      const y = wordAt(w, t - 2);
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      w[t] = (wordAt(w, t - 16) + s0 + wordAt(w, t - 7) + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = [wordAt(h, 0), wordAt(h, 1), wordAt(h, 2), wordAt(h, 3), wordAt(h, 4), wordAt(h, 5), wordAt(h, 6), wordAt(h, 7)];
    for (let t = 0; t < 64; t++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + wordAt(K, t) + wordAt(w, t)) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    for (const [i, word] of [a, b, c, d, e, f, g, hh].entries()) {
      h[i] = (wordAt(h, i) + word) >>> 0;
    }
  }
  return Array.from(h, (word) => word.toString(16).padStart(8, '0')).join('');
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/** `words[index]`: SHA-256's indexes always fall inside its arrays, so one outside is a bug and throws. */
function wordAt(words: Uint32Array, index: number): number {
  const word = words[index];
  if (word === undefined) throw new RangeError(`word ${index} is outside the ${words.length} words`);
  return word;
}
