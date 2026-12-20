import { readApplyPatch as readSharedPatch } from "../../../plugin-api/index.js";
const SYNTAX = {
    grammar: 'word',
    trim: (text) => text.trim(),
    trimEnd: (text) => text.trimEnd(),
};
/** The file operations of an OpenCode `patch` call's text, with its own trim set and grammar. */
export function readApplyPatch(patch) {
    return readSharedPatch(patch, SYNTAX);
}
