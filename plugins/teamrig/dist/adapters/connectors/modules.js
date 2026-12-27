/**
 * Each module the loader takes from a connector, by its path in this folder, loaded at its call. Every import is
 * written out, as a bundler follows no path built at run time (T6807).
 */
export const CONNECTOR_MODULES = {
    'github/declaration.ts': () => import("./github/declaration.js"),
    'github/index.ts': () => import("./github/index.js"),
    'github/step-texts.ts': () => import("./github/step-texts.js"),
    'jira/declaration.ts': () => import("./jira/declaration.js"),
    'jira/index.ts': () => import("./jira/index.js"),
    'local/declaration.ts': () => import("./local/declaration.js"),
    'local/index.ts': () => import("./local/index.js"),
};
