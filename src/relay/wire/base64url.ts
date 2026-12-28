// base64url as src/relay/contract/protocol.md writes every key, id, hash, challenge and token in JSON: RFC 4648 section 5, no
// padding. Node's own decoder skips characters it does not know, so the decoder here takes only the one spelling the
// encoder writes: two spellings of the same bytes would let a token or id match under a different string.

const ALPHABET = /^[A-Za-z0-9_-]*$/;

export function toBase64url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
}

/** The bytes of `text`, or undefined when it is not canonical base64url or (with `length`) not that many bytes. */
export function fromBase64url(text: string, length?: number): Uint8Array | undefined {
  if (!ALPHABET.test(text)) {
    return undefined;
  }
  const bytes = new Uint8Array(Buffer.from(text, 'base64url'));
  if (toBase64url(bytes) !== text) {
    return undefined;
  }
  if (length !== undefined && bytes.length !== length) {
    return undefined;
  }
  return bytes;
}
