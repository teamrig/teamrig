/**
 * Each module the loader takes from a host adapter, by its path in this folder, loaded at its call. Every import is
 * written out, as a bundler follows no path built at run time (T6807).
 */
export const HOST_MODULES = {
    'claude-code/declaration.ts': () => import("./claude-code/declaration.js"),
    'claude-code/index.ts': () => import("./claude-code/index.js"),
    'claude-code/step-texts.ts': () => import("./claude-code/step-texts.js"),
    'codex-cli/declaration.ts': () => import("./codex-cli/declaration.js"),
    'codex-cli/index.ts': () => import("./codex-cli/index.js"),
    'codex-cli/step-texts.ts': () => import("./codex-cli/step-texts.js"),
    'antigravity-cli/declaration.ts': () => import("./antigravity-cli/declaration.js"),
    'antigravity-cli/index.ts': () => import("./antigravity-cli/index.js"),
    'antigravity-cli/step-texts.ts': () => import("./antigravity-cli/step-texts.js"),
    'opencode/declaration.ts': () => import("./opencode/declaration.js"),
    'opencode/index.ts': () => import("./opencode/index.js"),
    'opencode/step-texts.ts': () => import("./opencode/step-texts.js"),
};
