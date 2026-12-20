import { readApplyPatch as readSharedPatch, type PatchOperation, type PatchReading, type PatchSyntax } from '../../../plugin-api/index.ts';

export type { PatchOperation, PatchReading };

/**
 * Rust's `str::trim` set (Unicode White_Space). JavaScript's `trim` differs: it leaves U+0085 and takes off U+FEFF,
 * so the shared reader is given this host's set. The behaviour stays the adapter's own, proved by its specs.
 */
const RUST_WHITE_SPACE: ReadonlySet<number> = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
  0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);

function trimEnd(text: string): string {
  let end = text.length;
  while (end > 0 && RUST_WHITE_SPACE.has(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  return text.slice(0, end);
}

function trim(text: string): string {
  const ended = trimEnd(text);
  let start = 0;
  while (start < ended.length && RUST_WHITE_SPACE.has(ended.charCodeAt(start))) {
    start += 1;
  }
  return ended.slice(start);
}

const SYNTAX: PatchSyntax = { grammar: 'strict', trim, trimEnd };

/** The file operations of an `apply_patch` call's patch text, or why this host would not read it either. */
export function readApplyPatch(patch: string): PatchReading {
  return readSharedPatch(patch, SYNTAX);
}
