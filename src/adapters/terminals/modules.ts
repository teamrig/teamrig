/**
 * Each module the loader takes from a terminal adapter, by its path in this folder, loaded at its call. Every import is
 * written out, as a bundler follows no path built at run time (T6807).
 */
export const TERMINAL_MODULES: Readonly<Record<string, () => Promise<unknown>>> = {
  'tmux/declaration.ts': () => import('./tmux/declaration.ts'),
  'tmux/index.ts': () => import('./tmux/index.ts'),
  'windows-terminal/declaration.ts': () => import('./windows-terminal/declaration.ts'),
  'windows-terminal/index.ts': () => import('./windows-terminal/index.ts'),
  'windows-console/declaration.ts': () => import('./windows-console/declaration.ts'),
  'windows-console/index.ts': () => import('./windows-console/index.ts'),
  'macos-terminal/declaration.ts': () => import('./macos-terminal/declaration.ts'),
  'macos-terminal/index.ts': () => import('./macos-terminal/index.ts'),
  'iterm2/declaration.ts': () => import('./iterm2/declaration.ts'),
  'iterm2/index.ts': () => import('./iterm2/index.ts'),
  'gnome-terminal/declaration.ts': () => import('./gnome-terminal/declaration.ts'),
  'gnome-terminal/index.ts': () => import('./gnome-terminal/index.ts'),
  'konsole/declaration.ts': () => import('./konsole/declaration.ts'),
  'konsole/index.ts': () => import('./konsole/index.ts'),
  'x-terminal-emulator/declaration.ts': () => import('./x-terminal-emulator/declaration.ts'),
  'x-terminal-emulator/index.ts': () => import('./x-terminal-emulator/index.ts'),
  'headless/declaration.ts': () => import('./headless/declaration.ts'),
  'headless/index.ts': () => import('./headless/index.ts'),
};
