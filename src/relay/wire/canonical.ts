// The canonical encoding of src/relay/contract/protocol.md: a list of fields in a fixed order, each its u32 big-endian length
// and then its bytes. Every signed byte string and the envelope itself use it, so a signature never covers JSON,
// whose key order and number forms two implementations could write differently.

/** Why a reader refused its input: each maps to the contract's `malformed` refusal. */
export type WireRefusal = 'truncated' | 'trailing' | 'length';

export class WireError extends Error {
  readonly refusal: WireRefusal;

  constructor(refusal: WireRefusal, message: string) {
    super(message);
    this.name = 'WireError';
    this.refusal = refusal;
  }
}

const LENGTH_BYTES = 4;
const MAX_FIELD = 0xffff_ffff;

export function encodeFields(fields: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const field of fields) {
    if (field.length > MAX_FIELD) {
      throw new WireError('length', `a field of ${field.length} bytes does not fit a u32 length`);
    }
    total += LENGTH_BYTES + field.length;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const field of fields) {
    view.setUint32(at, field.length);
    at += LENGTH_BYTES;
    out.set(field, at);
    at += field.length;
  }
  return out;
}

/**
 * Reads canonical fields one by one, each held to its allowed length before its bytes are read, so a forged length
 * never makes the reader slice past the input. end() refuses bytes left after the last field.
 */
export class FieldReader {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  #at = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  field(name: string, min: number, max: number): Uint8Array {
    if (this.#bytes.length - this.#at < LENGTH_BYTES) {
      throw new WireError('truncated', `${name}: the input ends before its length`);
    }
    const length = this.#view.getUint32(this.#at);
    this.#at += LENGTH_BYTES;
    if (length < min || length > max) {
      const allowed = min === max ? `${min}` : `${min} to ${max}`;
      throw new WireError('length', `${name}: ${length} bytes, allowed ${allowed}`);
    }
    if (this.#bytes.length - this.#at < length) {
      throw new WireError('truncated', `${name}: the input ends inside its ${length} bytes`);
    }
    const value = this.#bytes.subarray(this.#at, this.#at + length);
    this.#at += length;
    return value;
  }

  end(): void {
    const left = this.#bytes.length - this.#at;
    if (left !== 0) {
      throw new WireError('trailing', `${left} bytes after the last field`);
    }
  }
}

export function requireLength(name: string, value: Uint8Array, length: number): void {
  if (value.length !== length) {
    throw new WireError('length', `${name}: ${value.length} bytes, allowed ${length}`);
  }
}

export function u16(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`${value} is not a u16`);
  }
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value);
  return out;
}

export function u64(value: bigint): Uint8Array {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`${value} is not a u64`);
  }
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value);
  return out;
}

export function readU16(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(0);
}

export function readU64(bytes: Uint8Array): bigint {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0);
}
