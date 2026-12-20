import { readApplyPatch as readSharedPatch, type PatchOperation, type PatchReading, type PatchSyntax } from '../../../plugin-api/index.ts';

export type { PatchOperation, PatchReading };

const SYNTAX: PatchSyntax = {
  grammar: 'word',
  trim: (text) => text.trim(),
  trimEnd: (text) => text.trimEnd(),
};

/** The file operations of an OpenCode `patch` call's text, with its own trim set and grammar. */
export function readApplyPatch(patch: string): PatchReading {
  return readSharedPatch(patch, SYNTAX);
}
