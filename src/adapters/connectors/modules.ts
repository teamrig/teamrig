/**
 * Each module the loader takes from a connector, by its path in this folder, loaded at its call. Every import is
 * written out, as a bundler follows no path built at run time (T6807).
 */
export const CONNECTOR_MODULES: Readonly<Record<string, () => Promise<unknown>>> = {
  'github/declaration.ts': () => import('./github/declaration.ts'),
  'github/index.ts': () => import('./github/index.ts'),
  'github/step-texts.ts': () => import('./github/step-texts.ts'),
  'jira/declaration.ts': () => import('./jira/declaration.ts'),
  'jira/index.ts': () => import('./jira/index.ts'),
  'local/declaration.ts': () => import('./local/declaration.ts'),
  'local/index.ts': () => import('./local/index.ts'),
  'mastodon/declaration.ts': () => import('./mastodon/declaration.ts'),
  'mastodon/index.ts': () => import('./mastodon/index.ts'),
};
