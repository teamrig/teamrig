import type { ToolCallShape } from '../ports/host/index.ts';

/** The tool name `patchToolCall` reads as one edit of several files. */
export const PATCH_TOOL = 'apply_patch';

/**
 * A host's tool-call shape whose patch tool edits several files in one call, as Codex's does: a `PATCH_TOOL` call's
 * `command` input lists its files, one per line. Every other call is read by `base`.
 */
export function patchToolCall(base: ToolCallShape): ToolCallShape {
  return {
    normalize(name, input) {
      const command = input['command'];
      if (name !== PATCH_TOOL || typeof command !== 'string') {
        return base.normalize(name, input);
      }
      return { kind: 'edit', name, input, files: command.split('\n').map((path) => ({ path, texts: [], change: undefined })) };
    },
  };
}
