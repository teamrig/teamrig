/**
 * Each module the loader takes from a terminal adapter, by its path in this folder, loaded at its call. Every import is
 * written out, as a bundler follows no path built at run time (T6807).
 */
export const TERMINAL_MODULES = {
    'tmux/declaration.ts': () => import("./tmux/declaration.js"),
    'tmux/index.ts': () => import("./tmux/index.js"),
    'windows-terminal/declaration.ts': () => import("./windows-terminal/declaration.js"),
    'windows-terminal/index.ts': () => import("./windows-terminal/index.js"),
    'macos-terminal/declaration.ts': () => import("./macos-terminal/declaration.js"),
    'macos-terminal/index.ts': () => import("./macos-terminal/index.js"),
    'iterm2/declaration.ts': () => import("./iterm2/declaration.js"),
    'iterm2/index.ts': () => import("./iterm2/index.js"),
    'gnome-terminal/declaration.ts': () => import("./gnome-terminal/declaration.js"),
    'gnome-terminal/index.ts': () => import("./gnome-terminal/index.js"),
    'konsole/declaration.ts': () => import("./konsole/declaration.js"),
    'konsole/index.ts': () => import("./konsole/index.js"),
    'x-terminal-emulator/declaration.ts': () => import("./x-terminal-emulator/declaration.js"),
    'x-terminal-emulator/index.ts': () => import("./x-terminal-emulator/index.js"),
    'headless/declaration.ts': () => import("./headless/declaration.js"),
    'headless/index.ts': () => import("./headless/index.js"),
};
