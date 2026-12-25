/**
 * Each module the loader takes from a host adapter, by its path in this folder, loaded at its call. Every import is
 * written out, as a bundler follows no path built at run time (T6807).
 */
export const HOST_MODULES: Readonly<Record<string, () => Promise<unknown>>> = {
  'claude-code/declaration.ts': () => import('./claude-code/declaration.ts'),
  'claude-code/index.ts': () => import('./claude-code/index.ts'),
  'claude-code/step-texts.ts': () => import('./claude-code/step-texts.ts'),
  'codex-cli/declaration.ts': () => import('./codex-cli/declaration.ts'),
  'codex-cli/index.ts': () => import('./codex-cli/index.ts'),
  'codex-cli/step-texts.ts': () => import('./codex-cli/step-texts.ts'),
  'antigravity-cli/declaration.ts': () => import('./antigravity-cli/declaration.ts'),
  'antigravity-cli/index.ts': () => import('./antigravity-cli/index.ts'),
  'antigravity-cli/step-texts.ts': () => import('./antigravity-cli/step-texts.ts'),
  'opencode/declaration.ts': () => import('./opencode/declaration.ts'),
  'opencode/index.ts': () => import('./opencode/index.ts'),
  'opencode/step-texts.ts': () => import('./opencode/step-texts.ts'),
};
