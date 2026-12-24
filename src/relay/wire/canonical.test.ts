import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encodeFields, FieldReader, readU16, readU64, u16, u64, WireError } from './canonical.ts';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof WireError) {
      return error.refusal;
    }
    throw error;
  }
  return 'none';
}

describe('canonical encoding', () => {
  it('writes each field as its u32 big-endian length and its bytes', () => {
    const encoded = encodeFields([Uint8Array.of(0xaa), new Uint8Array(0), Uint8Array.of(1, 2)]);
    assert.deepEqual([...encoded], [0, 0, 0, 1, 0xaa, 0, 0, 0, 0, 0, 0, 0, 2, 1, 2]);
  });

  it('reads back what it wrote, each field held to its allowed length', () => {
    const reader = new FieldReader(encodeFields([Uint8Array.of(7, 8), Uint8Array.of(9)]));
    assert.deepEqual([...reader.field('a', 2, 2)], [7, 8]);
    assert.deepEqual([...reader.field('b', 1, 4)], [9]);
    reader.end();
  });

  it('reads a field from a view into a larger buffer at its own offset', () => {
    const backing = new Uint8Array(20).fill(0xff);
    const encoded = encodeFields([Uint8Array.of(5)]);
    backing.set(encoded, 3);
    const reader = new FieldReader(backing.subarray(3, 3 + encoded.length));
    assert.deepEqual([...reader.field('a', 1, 1)], [5]);
    reader.end();
  });

  it('refuses an input that ends before a length', () => {
    assert.equal(refusal(() => new FieldReader(Uint8Array.of(0, 0, 0)).field('a', 0, 10)), 'truncated');
  });

  it('refuses a field whose bytes run past the end', () => {
    assert.equal(refusal(() => new FieldReader(Uint8Array.of(0, 0, 0, 3, 1, 2)).field('a', 0, 10)), 'truncated');
  });

  it('refuses a length outside the allowed range before reading its bytes', () => {
    const huge = Uint8Array.of(0xff, 0xff, 0xff, 0xff);
    assert.equal(refusal(() => new FieldReader(huge).field('a', 0, 10)), 'length');
    const short = encodeFields([Uint8Array.of(1)]);
    assert.equal(refusal(() => new FieldReader(short).field('a', 2, 2)), 'length');
  });

  it('refuses bytes left after the last field', () => {
    const reader = new FieldReader(Uint8Array.of(0, 0, 0, 1, 9, 0));
    reader.field('a', 1, 1);
    assert.equal(refusal(() => reader.end()), 'trailing');
  });

  it('writes u16 and u64 big-endian and refuses values out of range', () => {
    assert.deepEqual([...u16(0x0102)], [1, 2]);
    assert.deepEqual([...u64(0x0102030405060708n)], [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(readU16(u16(65_535)), 65_535);
    assert.equal(readU64(u64(0xffff_ffff_ffff_ffffn)), 0xffff_ffff_ffff_ffffn);
    assert.throws(() => u16(65_536), RangeError);
    assert.throws(() => u16(1.5), RangeError);
    assert.throws(() => u64(-1n), RangeError);
    assert.throws(() => u64(0x1_0000_0000_0000_0000n), RangeError);
  });
});
